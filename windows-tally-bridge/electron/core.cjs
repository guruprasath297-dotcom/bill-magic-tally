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

const stockItemLocks = new Map();

function xmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function decodeXmlText(value) {
  return String(value ?? '')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (entity, hex) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    })
    .replace(/&#(\d{1,7});/g, (entity, digits) => {
      const codePoint = Number.parseInt(digits, 10);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    })
    .replace(/&amp;/gi, '&');
}

function extractLineErrors(body) {
  return [...String(body ?? '').matchAll(/<LINEERROR(?:\s[^>]*)?>([\s\S]*?)<\/LINEERROR\s*>/gi)]
    .map((match) => decodeXmlText(match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean);
}

function extractImportStatus(body) {
  return String(body ?? '').match(/<STATUS(?:\s[^>]*)?>([^<]*)<\/STATUS\s*>/i)?.[1]?.trim() || null;
}

function extractReportedErrorCount(body, parsedErrorCount) {
  const rawCount = String(body ?? '').match(/<ERRORS(?:\s[^>]*)?>([^<]*)<\/ERRORS\s*>/i)?.[1]?.trim();
  const count = Number.parseInt(rawCount ?? '', 10);
  return Number.isFinite(count) ? Math.max(count, parsedErrorCount) : parsedErrorCount;
}

function sanitizeActivityText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ')
    .replace(/\btb_[a-f0-9]{64}\b/gi, '[redacted bridge token]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .trim().slice(0, 240);
}

function stockItemImportResponseSummary(response, parsed, tallyStatus, errorCount) {
  const fields = [
    `HTTP=${response.status}`,
    `STATUS=${tallyStatus ?? 'not reported'}`,
    `CREATED=${parsed.created}`,
    `ALTERED=${parsed.altered}`,
    `ERRORS=${errorCount}`,
  ];
  const details = [...new Set(parsed.errors.map(sanitizeActivityText).filter(Boolean))];
  if (details.length) fields.push(`DETAIL=${details.join('; ').slice(0, 320)}`);
  return `Stock Item creation response: ${fields.join(', ')}`;
}

function extractMissingStockItem(errors) {
  for (const error of errors) {
    const text = decodeXmlText(error);
    const quoted = text.match(/stock\s+item\s*['"“‘]([\s\S]*?)['"”’]\s*(?:does not exist|doesn't exist|not found)\b/i);
    const unquoted = quoted ? null : text.match(/stock\s+item\s+(.+?)\s+(?:does not exist|doesn't exist|not found)\b/i);
    const name = (quoted?.[1] ?? unquoted?.[1] ?? '').trim();
    if (name) return name;
  }
  return null;
}

function normalizeStockIdentity(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function buildStockItemNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Stock Item Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Stock Item Names"><TYPE>Stock Item</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>BaseUnits</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function buildStockItemImportRequest(item, tallyCompany) {
  const name = String(item?.name ?? '');
  const unit = String(item?.unit ?? '');
  if (!name.trim()) throw new Error('The missing Stock Item name was not supplied by PurchaseFlow.');
  if (!unit.trim()) throw new Error(`Cannot safely create Stock Item "${name}": PurchaseFlow did not supply a unit.`);
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  const escapedName = xmlEscape(name);
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import Data</TALLYREQUEST><TYPE>Data</TYPE><ID>All Masters</ID></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>${company ? `<STATICVARIABLES>${company}</STATICVARIABLES>` : ''}</REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKITEM Action="Create"><NAME>${escapedName}</NAME><BASEUNITS>${xmlEscape(unit)}</BASEUNITS><NAME.LIST TYPE="String"><NAME>${escapedName}</NAME></NAME.LIST></STOCKITEM></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}

function extractStockItems(body) {
  const items = [];
  const entries = /<STOCKITEM\b([^>]*)>([\s\S]*?)<\/STOCKITEM\s*>/gi;
  for (const match of String(body ?? '').matchAll(entries)) {
    const attributes = match[1];
    const contents = match[2];
    const attributeName = attributes.match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const elementName = contents.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const unit = contents.match(/<BASEUNITS(?:\s[^>]*)?>([\s\S]*?)<\/BASEUNITS\s*>/i)?.[1];
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) items.push({ name, unit: decodeXmlText(unit || '').trim() });
  }
  return items;
}

function matchStockItem(items, wanted) {
  const candidates = items.filter((item) => normalizeStockIdentity(item.name) === normalizeStockIdentity(wanted.name));
  if (!candidates.length) return { found: false, error: null };
  const exact = candidates.find((item) => item.name === wanted.name);
  if (!exact) {
    return { found: false, error: `A similarly named Stock Item already exists in Tally as "${candidates[0].name}"; no duplicate was created.` };
  }
  if (!exact.unit || normalizeStockIdentity(exact.unit) !== normalizeStockIdentity(wanted.unit)) {
    return { found: false, error: `Tally already has Stock Item "${exact.name}" with unit "${exact.unit || 'unknown'}", not the supplied unit "${wanted.unit}"; no duplicate was created.` };
  }
  return { found: true, error: null };
}

function resolveStockItemMetadata(stockItems, missingName) {
  const wantedIdentity = normalizeStockIdentity(missingName);
  const matches = (Array.isArray(stockItems) ? stockItems : []).filter((item) =>
    normalizeStockIdentity(item?.stock_item_name ?? item?.name) === wantedIdentity);
  if (!matches.length) return { ok: false, error: `PurchaseFlow did not provide metadata for missing Stock Item "${missingName}"; no item was created.` };

  const names = [...new Set(matches.map((item) => String(item.stock_item_name ?? item.name ?? '')))];
  if (names.length !== 1) {
    return { ok: false, error: `PurchaseFlow supplied conflicting name or unit details for Stock Item "${missingName}"; no item was created.` };
  }
  const name = names[0];
  const matchingNames = matches.filter((item) => String(item.stock_item_name ?? item.name ?? '') === name);
  const validUnits = matchingNames.map((item) => String(item.unit ?? '').trim()).filter(Boolean);
  if (!validUnits.length) return { ok: false, error: `Cannot safely create Stock Item "${name}": PurchaseFlow did not supply a unit.` };
  const units = [...new Set(validUnits.map(normalizeStockIdentity))];
  if (units.length !== 1) {
    return { ok: false, error: `PurchaseFlow supplied conflicting name or unit details for Stock Item "${missingName}"; no item was created.` };
  }
  const unit = validUnits[0];
  if (!name.trim()) return { ok: false, error: `Cannot safely create Stock Item "${missingName}": its exact name is missing.` };
  return { ok: true, item: { name, unit } };
}

async function postXml(port, body, fetchImpl) {
  const response = await fetchImpl(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'text/xml; charset=utf-8', accept: 'application/xml, text/xml' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}

async function readTallyStockItems(port, tallyCompany, fetchImpl) {
  const response = await postXml(port, buildStockItemNamesRequest(tallyCompany), fetchImpl);
  if (!response.ok) {
    const preview = safeResponsePreview(response.text);
    throw new Error(`TallyPrime stock-item lookup returned HTTP ${response.status}.${preview ? ` Response: ${preview}` : ''}`);
  }
  const xml = xmlDocumentInfo(response.text);
  if (!xml.valid) throw new Error(`${xml.error}${safeResponsePreview(response.text) ? ` Response: ${safeResponsePreview(response.text)}` : ''}`);
  const errors = extractLineErrors(response.text);
  if (errors.length) throw new Error(`TallyPrime stock-item lookup failed: ${errors.join('; ')}`);
  const status = response.text.match(/<STATUS(?:\s[^>]*)?>([^<]*)<\/STATUS\s*>/i)?.[1].trim();
  if (status !== '1') throw new Error(`TallyPrime did not confirm the stock-item lookup${status ? ` (status ${status})` : ''}.`);
  return extractStockItems(response.text);
}

async function withStockItemLock(key, operation) {
  const previous = stockItemLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const queued = previous.then(() => gate);
  stockItemLocks.set(key, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (stockItemLocks.get(key) === queued) stockItemLocks.delete(key);
  }
}

function ensureStockItem(job, item, fetchImpl, onActivity = () => {}) {
  const port = normalizeTallyPort(job.port);
  const tallyCompany = typeof job.tally_company === 'string' ? job.tally_company : null;
  const lockKey = `${port}\u0000${tallyCompany ?? ''}\u0000${normalizeStockIdentity(item.name)}`;
  return withStockItemLock(lockKey, async () => {
    let existingItems;
    try {
      existingItems = await readTallyStockItems(port, tallyCompany, fetchImpl);
    } catch (error) {
      return { ok: false, created: false, error: error instanceof Error ? error.message : 'Could not verify the Stock Item in TallyPrime.', response: null };
    }

    const initialMatch = matchStockItem(existingItems, item);
    if (initialMatch.error) return { ok: false, created: false, error: initialMatch.error, response: null };
    if (initialMatch.found) return { ok: true, created: false, error: null, response: null };

    let createResponse;
    try {
      onActivity(`Creating Stock Item in TallyPrime: ${item.name}`);
      createResponse = await postXml(port, buildStockItemImportRequest(item, tallyCompany), fetchImpl);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'The Stock Item import request failed.';
      return { ok: false, created: false, error: `Could not create Stock Item "${item.name}": ${reason}`, response: null };
    }

    const created = createResponse.ok ? parseTallyResponse(createResponse.text) : {
      ok: false, created: 0, altered: 0, errors: [`TallyPrime returned HTTP ${createResponse.status}.${safeResponsePreview(createResponse.text) ? ` Response: ${safeResponsePreview(createResponse.text)}` : ''}`], voucherNumber: null, missingStockItem: null,
    };
    const tallyStatus = extractImportStatus(createResponse.text);
    const errorCount = extractReportedErrorCount(createResponse.text, created.errors.length);
    if (tallyStatus && tallyStatus !== '1') {
      created.errors.push(`TallyPrime reported import status ${tallyStatus}.`);
      created.ok = false;
    }
    onActivity(stockItemImportResponseSummary(createResponse, created, tallyStatus, errorCount));
    if (!createResponse.ok || !created.ok || created.created + created.altered === 0) {
      const createReason = created.errors.join('; ') || 'TallyPrime did not confirm that the Stock Item was created.';
      return { ok: false, created: false, error: `Could not create Stock Item "${item.name}": ${createReason}`, response: createResponse.text };
    }

    let verifiedItems;
    try {
      verifiedItems = await readTallyStockItems(port, tallyCompany, fetchImpl);
    } catch (error) {
      const verifyReason = error instanceof Error ? error.message : 'TallyPrime could not confirm the Stock Item.';
      const createReason = created.errors.join('; ') || (created.ok ? 'The import response indicated success.' : 'The import response did not confirm creation.');
      return { ok: false, created: false, error: `Could not verify Stock Item "${item.name}" after import. ${createReason} ${verifyReason}`, response: createResponse.text };
    }

    const verifiedMatch = matchStockItem(verifiedItems, item);
    if (verifiedMatch.found) {
      return { ok: true, created: created.ok && created.created > 0, error: null, response: createResponse.text };
    }
    const createReason = created.errors.join('; ') || 'TallyPrime did not confirm that the Stock Item was created.';
    const verificationReason = verifiedMatch.error || 'The Stock Item was not found in Tally after the import.';
    return { ok: false, created: false, error: `Could not create Stock Item "${item.name}": ${verificationReason} ${createReason}`, response: createResponse.text };
  });
}

function importFailure(error, prefix = '') {
  const message = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    ? 'TallyPrime did not respond within the time limit.'
    : error instanceof Error ? error.message : 'Could not reach TallyPrime on the configured local port.';
  return { ok: false, created: 0, altered: 0, errors: [`${prefix}${message}`], voucherNumber: null, response: null, missingStockItem: null };
}

async function sendPurchaseImport(job, fetchImpl) {
  const response = await fetchImpl(`http://127.0.0.1:${normalizeTallyPort(job.port)}`, {
    method: 'POST',
    headers: { 'content-type': job.mode === 'XML' ? 'text/xml; charset=utf-8' : 'application/json; charset=utf-8', accept: 'application/xml, text/xml, application/json' },
    body: job.payload,
    signal: AbortSignal.timeout(60_000),
  });
  const responseText = await response.text();
  const parsed = response.ok ? parseTallyResponse(responseText) : {
    ok: false, created: 0, altered: 0, errors: [`TallyPrime returned HTTP ${response.status}.${safeResponsePreview(responseText) ? ` Response: ${safeResponsePreview(responseText)}` : ''}`], voucherNumber: null, missingStockItem: null,
  };
  if (!parsed.ok && parsed.errors.length === 0) parsed.errors.push('TallyPrime did not confirm that it created or changed the purchase.');
  return { ...parsed, response: responseText.slice(0, 40_000) };
}

async function processPurchaseWithStockRecovery(job, fetchImpl = globalThis.fetch, onActivity = () => {}) {
  let first;
  try {
    first = await sendPurchaseImport(job, fetchImpl);
  } catch (error) {
    return importFailure(error);
  }
  if (first.ok) return first;
  if (first.created + first.altered > 0) {
    return { ...first, errors: [...first.errors, 'The purchase was not retried because TallyPrime reported a created or altered voucher. Check the Purchase Register before retrying.'] };
  }
  if (!first.missingStockItem) return first;

  const missingName = first.missingStockItem;
  onActivity(`Stock Item not found: ${missingName}`);
  const metadata = resolveStockItemMetadata(job.stock_items, missingName);
  if (!metadata.ok) return { ...first, errors: [...first.errors, metadata.error] };

  const ensured = await ensureStockItem(job, metadata.item, fetchImpl, onActivity);
  if (!ensured.ok) {
    onActivity(`Could not create Stock Item: ${ensured.error}`);
    return { ...first, errors: [...first.errors, ensured.error], response: ensured.response || first.response };
  }
  onActivity(ensured.created ? 'Stock Item created successfully.' : 'Stock Item already exists in TallyPrime; skipped duplicate creation.');
  onActivity('Retrying purchase after Stock Item creation...');

  try {
    return await sendPurchaseImport(job, fetchImpl);
  } catch (error) {
    return importFailure(error, 'Purchase retry failed: ');
  }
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
  if (!text) return { ok: false, created: 0, altered: 0, errors: ['TallyPrime returned an empty response.'], voucherNumber: null, missingStockItem: null };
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
        .map((item) => decodeXmlText(String(item).trim())).filter(Boolean);
      const errors = toErrorList(lineErrors);
      const numericErrorCount = typeof errorValue === 'number' || (typeof errorValue === 'string' && /^\d+$/.test(errorValue.trim()));
      if (!numericErrorCount) errors.push(...toErrorList(errorValue));
      const created = asNumber(value(data, ['created', 'CREATED']));
      const altered = asNumber(value(data, ['altered', 'ALTERED']));
      const voucherNumber = value(data, ['lastvchid', 'lastvch_id', 'lastvchno', 'vouchernumber']);
      const explicitErrors = asNumber(numericErrorCount ? errorValue : value(data, ['errorcount', 'error_count']));
      if (explicitErrors > 0 && errors.length === 0) errors.push('TallyPrime reported an import error.');
      return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: voucherNumber ? String(voucherNumber) : null, missingStockItem: extractMissingStockItem(errors) };
    } catch {
      return {
        ok: false,
        created: 0,
        altered: 0,
        errors: ['TallyPrime returned malformed JSON and did not confirm whether the purchase was added. Check TallyPrime’s Purchase Register before retrying. If the voucher is absent, switch the connection mode to JSONEx or XML (fallback), then retry.'],
        voucherNumber: null,
        missingStockItem: null,
      };
    }
  }
  const tag = (name) => text.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'i'))?.[1]?.trim();
  const errors = extractLineErrors(text);
  const created = Number.parseInt(tag('CREATED') || '0', 10) || 0;
  const altered = Number.parseInt(tag('ALTERED') || '0', 10) || 0;
  if ((Number.parseInt(tag('ERRORS') || '0', 10) || 0) > 0 && errors.length === 0) errors.push('TallyPrime reported an import error.');
  return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: tag('LASTVCHID') || null, missingStockItem: extractMissingStockItem(errors) };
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

module.exports = { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, parseTallyResponse, buildStockItemNamesRequest, buildStockItemImportRequest, extractStockItems, processPurchaseWithStockRecovery, makeResult, newRequestId };
