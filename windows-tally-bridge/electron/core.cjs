const crypto = require('node:crypto');

function normalizeAutoStartPreference(value) {
  return value === true;
}

function normalizeServerUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('Enter the web address of your PurchaseFlow app.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Use a secure https address for your PurchaseFlow app.');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Enter only the app address, without a page or extra text.');
  }
  return url.origin;
}

function normalizeTallyPort(value, fallback = 9000) {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('The Tally port is invalid. Check Connection settings in PurchaseFlow.');
  }
  return port;
}

const TALLY_HEALTH_TEXT = 'TallyPrime Server is Running';
const TALLY_COMPANIES_PROBE = '<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>List of Companies</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="List of Companies"><TYPE>Company</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>';

function safeResponsePreview(body) {
  return String(body ?? '').replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function xmlDocumentInfo(body) {
  const text = String(body ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) return { valid: false, error: 'TallyPrime returned an empty response.' };

  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+[^<>]*)?\s*\/?>/g;
  const stack = [];
  let root = null;
  let rootCount = 0;
  let cursor = 0;
  let match;

  while ((match = tokenPattern.exec(text)) !== null) {
    const gap = text.slice(cursor, match.index);
    if (/[<>]/.test(gap) || (!stack.length && gap.trim())) return { valid: false, error: 'TallyPrime returned malformed XML.' };
    const token = match[0];
    cursor = tokenPattern.lastIndex;

    if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!DOCTYPE')) continue;
    if (token.startsWith('<![CDATA[')) {
      if (!stack.length) return { valid: false, error: 'TallyPrime returned malformed XML.' };
      continue;
    }

    const closing = token.match(/^<\/([A-Za-z_][\w.:-]*)\s*>$/);
    if (closing) {
      if (stack.pop() !== closing[1]) return { valid: false, error: 'TallyPrime returned malformed XML.' };
      continue;
    }

    const opening = token.match(/^<([A-Za-z_][\w.:-]*)(?:\s+[^<>]*)?\s*\/?>$/);
    if (!opening) return { valid: false, error: 'TallyPrime returned malformed XML.' };
    if (!stack.length) {
      root = opening[1];
      rootCount += 1;
    }
    if (!/\/\s*>$/.test(token)) stack.push(opening[1]);
  }

  const tail = text.slice(cursor);
  if (/[<>]/.test(tail) || (!stack.length && tail.trim()) || stack.length || rootCount !== 1) {
    return { valid: false, error: 'TallyPrime returned malformed XML.' };
  }

  if (!root || !['ENVELOPE', 'RESPONSE'].includes(root.toUpperCase())) {
    return { valid: false, error: 'TallyPrime returned an unexpected XML response.' };
  }

  return { valid: true, root };
}

function getNetworkErrorDetails(error) {
  const chain = [];
  let current = error;
  while (current && typeof current === 'object' && chain.length < 6) {
    chain.push(current);
    current = current.cause;
  }
  const code = chain.map((item) => item.code).find((value) => typeof value === 'string');
  const deepest = chain[chain.length - 1] || error;
  const message = typeof deepest?.message === 'string' ? deepest.message : 'The network request failed.';
  const timedOut = chain.some((item) => item.name === 'TimeoutError' || item.name === 'AbortError' || item.code === 'ETIMEDOUT');
  let reason = 'Network error';
  if (timedOut) reason = 'Connection timeout';
  else if (code === 'ECONNREFUSED') reason = 'Connection refused';
  else if (['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) reason = 'DNS/network error';
  return { code, reason, message };
}

function connectionFailure(error, port) {
  const details = getNetworkErrorDetails(error);
  const parts = [`TallyPrime connection failed: ${details.reason}.`];
  if (details.code) parts.push(`Error code: ${details.code}.`);
  if (details.message) parts.push(`Error message: ${details.message}.`);
  const diagnostic = parts.join(' ').slice(0, 1000);
  return { running: false, status: 'CONNECTION_FAILED', company: null, companyCount: 0, version: null, port, httpStatus: null, error: diagnostic, message: diagnostic };
}

function extractCompanies(body) {
  const text = String(body ?? '');
  const entries = [...text.matchAll(/<COMPANY\b([^>]*)>/gi)];
  const names = entries.map((entry) => {
    const attributeName = entry[1].match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const closeIndex = text.indexOf('</COMPANY', entry.index + entry[0].length);
    const contents = closeIndex >= 0 ? text.slice(entry.index + entry[0].length, closeIndex) : '';
    const elementName = contents.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const name = attributeName || elementName;
    return name ? name.replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').trim() : null;
  }).filter(Boolean);
  return { count: entries.length, name: names[0] || null };
}

function httpFailure(response, body, port, healthReachable) {
  const preview = safeResponsePreview(body);
  const diagnostic = `TallyPrime returned HTTP ${response.status}. HTTP status: ${response.status}.${preview ? ` Response: ${preview}` : ''}`.slice(0, 1000);
  return { running: Boolean(healthReachable || response.status >= 100), status: 'HTTP_ERROR', company: null, companyCount: 0, version: null, port, httpStatus: response.status, error: diagnostic, message: diagnostic };
}

async function checkTallyConnection(port, fetchImpl = globalThis.fetch) {
  const boundedPort = normalizeTallyPort(port);
  const url = `http://127.0.0.1:${boundedPort}`;
  let healthReachable = false;
  let healthMessage = '';
  let healthDiagnostic = '';

  try {
    const health = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'text/xml, application/xml, text/plain' },
      signal: AbortSignal.timeout(3500),
    });
    const healthBody = await health.text();
    if (health.ok && /<RESPONSE\b[^>]*>\s*TallyPrime Server is Running\s*<\/RESPONSE\s*>/i.test(healthBody.trim())) {
      healthReachable = true;
      healthMessage = TALLY_HEALTH_TEXT;
    } else if (!health.ok) {
      healthDiagnostic = `GET health check returned HTTP ${health.status}.${safeResponsePreview(healthBody) ? ` Response: ${safeResponsePreview(healthBody)}` : ''}`;
    } else {
      healthDiagnostic = `GET health check returned an unexpected response${safeResponsePreview(healthBody) ? `: ${safeResponsePreview(healthBody)}` : '.'}`;
    }
  } catch (error) {
    healthDiagnostic = connectionFailure(error, boundedPort).error;
  }

  let response;
  let body;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'text/xml; charset=utf-8', accept: 'application/xml, text/xml, application/json' },
      body: TALLY_COMPANIES_PROBE,
      signal: AbortSignal.timeout(3500),
    });
    body = await response.text();
  } catch (error) {
    const failure = connectionFailure(error, boundedPort);
    if (healthReachable) {
      failure.running = true;
      failure.error = `${failure.error} The TallyPrime health endpoint did respond successfully.`.slice(0, 1000);
      failure.message = failure.error;
    } else if (healthDiagnostic && !failure.error.includes(healthDiagnostic)) {
      failure.error = `${failure.error} GET health check: ${healthDiagnostic}`.slice(0, 1000);
      failure.message = failure.error;
    }
    return failure;
  }

  if (!response.ok) {
    const failure = httpFailure(response, body, boundedPort, healthReachable);
    if (!healthReachable && healthDiagnostic) {
      failure.error = `${failure.error} GET health check: ${healthDiagnostic}`.slice(0, 1000);
      failure.message = failure.error;
    }
    return failure;
  }

  const text = String(body ?? '').replace(/^\uFEFF/, '').trim();
  const lineErrors = [...text.matchAll(/<LINEERROR(?:\s[^>]*)?>([\s\S]*?)<\/LINEERROR\s*>/gi)].map((item) => item[1].replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (lineErrors.length) {
    const diagnostic = `TallyPrime responded with an error: ${lineErrors.join('; ')} HTTP status: ${response.status}.`.slice(0, 1000);
    return { running: true, status: 'TALLY_ERROR', company: null, companyCount: 0, version: null, port: boundedPort, httpStatus: response.status, error: diagnostic, message: diagnostic };
  }

  const xml = xmlDocumentInfo(text);
  if (!xml.valid) {
    const preview = safeResponsePreview(text);
    const diagnostic = `${xml.error}${preview ? ` Response: ${preview}` : ''}`.slice(0, 1000);
    return { running: healthReachable || response.status >= 200, status: 'INVALID_RESPONSE', company: null, companyCount: 0, version: null, port: boundedPort, httpStatus: response.status, error: diagnostic, message: diagnostic };
  }

  const statusMatch = text.match(/<STATUS(?:\s[^>]*)?>([^<]*)<\/STATUS\s*>/i);
  const tallyStatus = statusMatch?.[1].trim();
  if (tallyStatus && tallyStatus !== '1') {
    const diagnostic = `TallyPrime rejected the company-list request. Tally status: ${tallyStatus}.`;
    return { running: true, status: 'TALLY_ERROR', company: null, companyCount: 0, version: null, port: boundedPort, httpStatus: response.status, error: diagnostic, message: diagnostic };
  }

  const companies = extractCompanies(text);
  if (tallyStatus !== '1' && companies.count === 0) {
    const diagnostic = 'TallyPrime returned valid XML but did not confirm the company-list request or return any companies.';
    return { running: true, status: 'INVALID_RESPONSE', company: null, companyCount: 0, version: null, port: boundedPort, httpStatus: response.status, error: diagnostic, message: diagnostic };
  }

  const detail = [
    'TallyPrime connected successfully.',
    `HTTP Status: ${response.status}.`,
    ...(healthMessage ? [`TallyPrime health check successful. Response: ${healthMessage}.`] : []),
    `TallyPrime XML test successful. Company count: ${companies.count}.`,
    ...(companies.name ? [`Company detected: ${companies.name}.`] : []),
  ].join(' ');
  return { running: true, status: 'CONNECTED', company: companies.name, companyCount: companies.count, version: null, port: boundedPort, httpStatus: response.status, error: null, message: detail };
}

function parseTallyResponse(body) {
  const text = String(body || '').replace(/^\uFEFF/, '').trim();
  if (!text) return { ok: false, created: 0, altered: 0, errors: ['TallyPrime returned an empty response.'], voucherNumber: null };
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      const normalizeKey = (key) => key.toLowerCase().replace(/[_-]/g, '');
      const value = (obj, keys) => {
        if (!obj || typeof obj !== 'object') return undefined;
        const wanted = new Set(keys.map(normalizeKey));
        const entry = Object.entries(obj).find(([key]) => wanted.has(normalizeKey(key)));
        return entry?.[1];
      };
      const asNumber = (v) => Number.parseInt(String(v ?? '0'), 10) || 0;
      const bodyData = value(value(parsed, ['body']), ['data']);
      const data = bodyData ?? value(parsed, ['data']) ?? parsed;
      const lineErrors = value(data, ['lineerror', 'lineerrors']);
      const errorValue = value(data, ['errors', 'error']);
      const toErrorList = (items) => (Array.isArray(items) ? items : items == null || items === '' ? [] : [items])
        .map((item) => String(item).trim()).filter(Boolean);
      const errors = toErrorList(lineErrors);
      const numericErrorCount = typeof errorValue === 'number' || (typeof errorValue === 'string' && /^\d+$/.test(errorValue.trim()));
      if (!numericErrorCount) errors.push(...toErrorList(errorValue));
      const created = asNumber(value(data, ['created', 'CREATED']));
      const altered = asNumber(value(data, ['altered', 'ALTERED']));
      const voucherNumber = value(data, ['lastvchid', 'lastvch_id', 'lastvchno', 'vouchernumber']);
      const explicitErrors = asNumber(numericErrorCount ? errorValue : value(data, ['errorcount', 'error_count']));
      if (explicitErrors > 0 && errors.length === 0) errors.push('TallyPrime reported an import error.');
      return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: voucherNumber ? String(voucherNumber) : null };
    } catch {
      return {
        ok: false,
        created: 0,
        altered: 0,
        errors: ['TallyPrime returned malformed JSON and did not confirm whether the purchase was added. Check TallyPrime’s Purchase Register before retrying. If the voucher is absent, switch the connection mode to JSONEx or XML (fallback), then retry.'],
        voucherNumber: null,
      };
    }
  }
  const tag = (name) => text.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'i'))?.[1]?.trim();
  const errors = [...text.matchAll(/<LINEERROR(?:\s[^>]*)?>([^<]*)<\/LINEERROR>/gi)].map((m) => m[1].trim()).filter(Boolean);
  const created = Number.parseInt(tag('CREATED') || '0', 10) || 0;
  const altered = Number.parseInt(tag('ALTERED') || '0', 10) || 0;
  if ((Number.parseInt(tag('ERRORS') || '0', 10) || 0) > 0 && errors.length === 0) errors.push('TallyPrime reported an import error.');
  return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: tag('LASTVCHID') || null };
}

function makeResult(job, outcome) {
  return {
    purchase_id: job.purchase_id,
    idempotency_key: job.idempotency_key,
    result: outcome.ok ? 'SUCCESS' : 'FAILED',
    tally_voucher_number: outcome.voucherNumber,
    tally_response: outcome.response ?? null,
    error_message: outcome.ok ? null : (outcome.errors || ['TallyPrime did not confirm the purchase.']).join('; ').slice(0, 2000),
    timestamp: new Date().toISOString(),
  };
}

function newRequestId() {
  return crypto.randomUUID();
}

module.exports = { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, parseTallyResponse, makeResult, newRequestId };
