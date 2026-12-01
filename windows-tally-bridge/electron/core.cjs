const crypto = require('node:crypto');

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

module.exports = { normalizeServerUrl, normalizeTallyPort, parseTallyResponse, makeResult, newRequestId };
