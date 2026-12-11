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

function extractMissingMaster(errors) {
  for (const error of errors) {
    const text = decodeXmlText(error);
    const typeMatch = text.match(/\b(stock\s+item|ledger)\b/i);
    if (!typeMatch || !/(?:does not exist|doesn't exist|not found|unknown)/i.test(text)) continue;
    const label = typeMatch[1].replace(/\s+/g, ' ');
    const afterType = text.slice(typeMatch.index + typeMatch[0].length);
    const quoted = afterType.match(/^\s*[:\-]?\s*['"“‘]([\s\S]*?)['"”’]/);
    const beforeMissing = afterType.split(/\b(?:does not exist|doesn't exist|not found|unknown)\b/i)[0] ?? '';
    const unquoted = quoted ? null : beforeMissing.replace(/^\s*[:\-]?\s*/, '').trim();
    const name = (quoted?.[1] ?? unquoted ?? '').replace(/[.!]+$/, '').trim();
    return { master_type: /ledger/i.test(label) ? 'LEDGER' : 'STOCK_ITEM', requested_name: name || null };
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
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Stock Item Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Stock Item Names"><TYPE>Stock Item</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>BaseUnits</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD><NATIVEMETHOD>HSNCode</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function buildLedgerNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Ledger Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Ledger Names"><TYPE>Ledger</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD><NATIVEMETHOD>PartyGSTIN</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function masterImportEnvelope(masterXml, tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import Data</TALLYREQUEST><TYPE>Data</TYPE><ID>All Masters</ID></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>${company ? `<STATICVARIABLES>${company}</STATICVARIABLES>` : ''}</REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${masterXml}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}

function buildStockItemImportRequest(item, tallyCompany) {
  const name = String(item?.master_name ?? item?.name ?? '').trim();
  const unit = String(item?.unit ?? '').trim();
  const parent = String(item?.parent_group ?? '').trim();
  if (!name) throw new Error('The approved Stock Item name is missing.');
  if (!unit) throw new Error(`Cannot create Stock Item "${name}": confirm its Tally unit first.`);
  if (!parent) throw new Error(`Cannot create Stock Item "${name}": confirm its Tally Stock Group first.`);
  const escapedName = xmlEscape(name);
  const gstRate = item.gst_rate == null ? null : Number(item.gst_rate);
  if (gstRate != null && (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100)) throw new Error('The approved GST rate must be between 0 and 100.');
  const date = String(item.applicable_from ?? '').replace(/-/g, '');
  if (date && !/^\d{8}$/.test(date)) throw new Error('The GST applicable date must be a valid YYYYMMDD date.');
  const hsn = String(item.hsn_code ?? '').trim();
  const taxability = String(item.taxability ?? 'Taxable');
  if (gstRate != null && !['Taxable', 'Exempt', 'Nil Rated', 'Non-GST'].includes(taxability)) throw new Error('Choose a valid Tally taxability value.');
  if (gstRate != null && taxability !== 'Taxable' && gstRate !== 0) throw new Error('Only Taxable items can have a non-zero GST rate.');
  const effectiveDate = date || new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const taxableRate = taxability === 'Taxable' ? gstRate ?? 0 : 0;
  const tax = gstRate == null ? '' : `<GSTAPPLICABLE>${taxability === 'Non-GST' ? 'Not Applicable' : 'Applicable'}</GSTAPPLICABLE><GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY><GSTDETAILS.LIST><APPLICABLEFROM>${effectiveDate}</APPLICABLEFROM><CALCULATIONTYPE>On Value</CALCULATIONTYPE><SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS>${hsn ? `<HSNCODE>${xmlEscape(hsn)}</HSNCODE>` : ''}<TAXABILITY>${taxability}</TAXABILITY><ISREVERSECHARGEAPPLICABLE>No</ISREVERSECHARGEAPPLICABLE><TYPEOFSUPPLY>Goods</TYPEOFSUPPLY><GSTINELIGIBLEITC>No</GSTINELIGIBLEITC><STATEWISEDETAILS.LIST><STATENAME>~[~ Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Central Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate / 2}</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>State Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate / 2}</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`;
  const hsnDetails = hsn ? `<HSNDETAILS.LIST><APPLICABLEFROM>${effectiveDate}</APPLICABLEFROM><HSNCODE>${xmlEscape(hsn)}</HSNCODE><SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS></HSNDETAILS.LIST>` : '';
  return masterImportEnvelope(`<STOCKITEM Action="Create"><NAME>${escapedName}</NAME><PARENT>${xmlEscape(parent)}</PARENT><BASEUNITS>${xmlEscape(unit)}</BASEUNITS><NAME.LIST TYPE="String"><NAME>${escapedName}</NAME></NAME.LIST>${tax}${hsnDetails}</STOCKITEM>`, tallyCompany);
}

function buildLedgerImportRequest(ledger, tallyCompany) {
  const name = String(ledger?.master_name ?? ledger?.name ?? '').trim();
  const parent = String(ledger?.parent_group ?? '').trim();
  if (!name) throw new Error('The approved Ledger name is missing.');
  if (!parent) throw new Error(`Cannot create Ledger "${name}": confirm its Tally group first.`);
  const gstin = String(ledger?.gstin ?? '').trim();
  const address = String(ledger?.address ?? '').trim();
  const state = String(ledger?.state ?? '').trim();
  const phone = String(ledger?.phone ?? '').trim();
  const details = [
    '<ISBILLWISEON>Yes</ISBILLWISEON>',
    gstin ? `<PARTYGSTIN>${xmlEscape(gstin)}</PARTYGSTIN>` : '',
    address ? `<ADDRESS.LIST><ADDRESS>${xmlEscape(address)}</ADDRESS></ADDRESS.LIST>` : '',
    state ? `<LEDSTATENAME>${xmlEscape(state)}</LEDSTATENAME>` : '',
    phone ? `<LEDGERMOBILE>${xmlEscape(phone)}</LEDGERMOBILE>` : '',
  ].join('');
  return masterImportEnvelope(`<LEDGER Action="Create"><NAME>${xmlEscape(name)}</NAME><PARENT>${xmlEscape(parent)}</PARENT>${details}</LEDGER>`, tallyCompany);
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
    const parent = contents.match(/<PARENT(?:\s[^>]*)?>([\s\S]*?)<\/PARENT\s*>/i)?.[1];
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) items.push({ name, unit: decodeXmlText(unit || '').trim(), parent: decodeXmlText(parent || '').trim() });
  }
  return items;
}

function extractLedgers(body) {
  const ledgers = [];
  const entries = /<LEDGER\b([^>]*)>([\s\S]*?)<\/LEDGER\s*>/gi;
  for (const match of String(body ?? '').matchAll(entries)) {
    const attributeName = match[1].match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const contents = match[2];
    const elementName = contents.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const parent = contents.match(/<PARENT(?:\s[^>]*)?>([\s\S]*?)<\/PARENT\s*>/i)?.[1];
    const gstin = contents.match(/<PARTYGSTIN(?:\s[^>]*)?>([\s\S]*?)<\/PARTYGSTIN\s*>/i)?.[1];
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) ledgers.push({ name, parent: decodeXmlText(parent || '').trim(), gstin: decodeXmlText(gstin || '').trim() });
  }
  return ledgers;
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

async function readTallyMasters(port, masterType, tallyCompany, fetchImpl) {
  const request = masterType === 'STOCK_ITEM' ? buildStockItemNamesRequest(tallyCompany) : buildLedgerNamesRequest(tallyCompany);
  const response = await postXml(port, request, fetchImpl);
  if (!response.ok) {
    const preview = safeResponsePreview(response.text);
    throw new Error(`TallyPrime ${masterType === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} lookup returned HTTP ${response.status}.${preview ? ` Response: ${preview}` : ''}`);
  }
  const xml = xmlDocumentInfo(response.text);
  if (!xml.valid) throw new Error(`${xml.error}${safeResponsePreview(response.text) ? ` Response: ${safeResponsePreview(response.text)}` : ''}`);
  const errors = extractLineErrors(response.text);
  if (errors.length) throw new Error(`TallyPrime master lookup failed: ${errors.join('; ')}`);
  const status = response.text.match(/<STATUS(?:\s[^>]*)?>([^<]*)<\/STATUS\s*>/i)?.[1].trim();
  if (status !== '1') throw new Error(`TallyPrime did not confirm the master lookup${status ? ` (status ${status})` : ''}.`);
  return masterType === 'STOCK_ITEM' ? extractStockItems(response.text) : extractLedgers(response.text);
}

async function createApprovedMaster(job, action, fetchImpl, onActivity = () => {}) {
  const port = normalizeTallyPort(job.port);
  const tallyCompany = typeof job.tally_company === 'string' ? job.tally_company : null;
  const type = action.master_type;
  const name = String(action.master_name ?? '').trim();
  const expected = type === 'STOCK_ITEM'
    ? { name, unit: String(action.unit ?? '').trim(), parent: String(action.parent_group ?? '').trim() }
    : { name, parent: String(action.parent_group ?? '').trim(), gstin: String(action.gstin ?? '').trim() };
  if (!name || !expected.parent || (type === 'STOCK_ITEM' && !expected.unit)) {
    return { ok: false, error: 'The approved master details are incomplete; update them in PurchaseFlow.', response: null };
  }
  let existing;
  try {
    existing = await readTallyMasters(port, type, tallyCompany, fetchImpl);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Could not verify the master in TallyPrime.', response: null };
  }
  const exact = existing.find((row) => row.name === name);
  if (exact) {
    const matches = type === 'STOCK_ITEM'
      ? normalizeStockIdentity(exact.unit) === normalizeStockIdentity(expected.unit) && normalizeStockIdentity(exact.parent) === normalizeStockIdentity(expected.parent)
      : normalizeStockIdentity(exact.parent) === normalizeStockIdentity(expected.parent) && (!expected.gstin || normalizeStockIdentity(exact.gstin) === normalizeStockIdentity(expected.gstin));
    if (!matches) return { ok: false, error: `TallyPrime already has "${name}" with different group, unit, or GSTIN details. No duplicate or alteration was attempted.`, response: null };
    onActivity(`${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} "${name}" already exists with the approved details; duplicate creation skipped.`);
    return { ok: true, created: false, master: { ...expected, master_type: type } };
  }

  let requestBody;
  try {
    requestBody = type === 'STOCK_ITEM' ? buildStockItemImportRequest(action, tallyCompany) : buildLedgerImportRequest(action, tallyCompany);
    onActivity(`Creating user-approved ${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} in TallyPrime: ${name}`);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The approved master details are invalid.', response: null };
  }
  let createResponse;
  try {
    createResponse = await postXml(port, requestBody, fetchImpl);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The approved master import failed.', response: null };
  }
  const parsed = createResponse.ok ? parseTallyResponse(createResponse.text) : {
    ok: false, created: 0, altered: 0,
    errors: [`TallyPrime returned HTTP ${createResponse.status}.${safeResponsePreview(createResponse.text) ? ` Response: ${safeResponsePreview(createResponse.text)}` : ''}`],
    voucherNumber: null, missingMaster: null,
  };
  const tallyStatus = extractImportStatus(createResponse.text);
  if (tallyStatus && tallyStatus !== '1') {
    parsed.errors.push(`TallyPrime reported import status ${tallyStatus}.`);
    parsed.ok = false;
  }
  onActivity(`${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} creation response: ${stockItemImportResponseSummary(createResponse, parsed, tallyStatus, extractReportedErrorCount(createResponse.text, parsed.errors.length)).replace('Stock Item creation response: ', '')}`);
  if (!createResponse.ok || !parsed.ok || parsed.created + parsed.altered === 0) {
    return { ok: false, error: parsed.errors.join('; ') || 'TallyPrime did not confirm that it created the approved master.', response: createResponse.text };
  }
  try {
    const verified = await readTallyMasters(port, type, tallyCompany, fetchImpl);
    const createdMaster = verified.find((row) => row.name === name);
    const matches = createdMaster && (type === 'STOCK_ITEM'
      ? normalizeStockIdentity(createdMaster.unit) === normalizeStockIdentity(expected.unit) && normalizeStockIdentity(createdMaster.parent) === normalizeStockIdentity(expected.parent)
      : normalizeStockIdentity(createdMaster.parent) === normalizeStockIdentity(expected.parent) && (!expected.gstin || normalizeStockIdentity(createdMaster.gstin) === normalizeStockIdentity(expected.gstin)));
    if (!matches) return { ok: false, error: `TallyPrime did not confirm the approved ${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} with the exact group and details after import.`, response: createResponse.text };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'TallyPrime could not verify the approved master after import.', response: createResponse.text };
  }
  onActivity(`TallyPrime confirmed the approved ${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} "${name}".`);
  return { ok: true, created: true, master: { ...expected, ...action, master_type: type } };
}

async function suggestTallyMasters(job, masterType, fetchImpl) {
  try {
    const rows = await readTallyMasters(normalizeTallyPort(job.port), masterType, job.tally_company, fetchImpl);
    const seen = new Set();
    return rows.filter((row) => row.name && !seen.has(row.name) && seen.add(row.name)).slice(0, 1000).map((row) => ({
      name: row.name.slice(0, 200),
      ...(row.unit ? { unit: row.unit.slice(0, 60) } : {}),
      ...(row.parent ? { parent_group: row.parent.slice(0, 200) } : {}),
      ...(row.gstin ? { gstin: row.gstin.slice(0, 15) } : {}),
    }));
  } catch {
    return [];
  }
}

function importFailure(error, prefix = '') {
  const message = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    ? 'TallyPrime did not respond within the time limit.'
    : error instanceof Error ? error.message : 'Could not reach TallyPrime on the configured local port.';
  return { ok: false, created: 0, altered: 0, errors: [`${prefix}${message}`], voucherNumber: null, response: null, missingMaster: null };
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
    ok: false, created: 0, altered: 0, errors: [`TallyPrime returned HTTP ${response.status}.${safeResponsePreview(responseText) ? ` Response: ${safeResponsePreview(responseText)}` : ''}`], voucherNumber: null, missingMaster: null,
  };
  if (!parsed.ok && parsed.errors.length === 0) parsed.errors.push('TallyPrime did not confirm that it created or changed the purchase.');
  return { ...parsed, response: responseText.slice(0, 40_000) };
}

async function processPurchaseWithStockRecovery(job, fetchImpl = globalThis.fetch, onActivity = () => {}) {
  let createdMaster = null;
  if (job.master_action) {
    const created = await createApprovedMaster(job, job.master_action, fetchImpl, onActivity);
    if (!created.ok) {
      const type = job.master_action.master_type;
      return {
        ok: false, created: 0, altered: 0, errors: [created.error], response: created.response ?? null,
        createdMaster: null,
        masterResolution: { master_type: type, status: 'CREATE_FAILED', requested_name: String(job.master_action.master_name ?? ''), message: String(created.error).slice(0, 2000), suggestions: [] },
      };
    }
    if (created.created) createdMaster = created.master;
  }
  let first;
  try {
    first = await sendPurchaseImport(job, fetchImpl);
  } catch (error) {
    return importFailure(error);
  }
  if (first.ok) return { ...first, ...(createdMaster ? { createdMaster } : {}) };
  if (first.created + first.altered > 0) {
    return { ...first, ...(createdMaster ? { createdMaster } : {}), errors: [...first.errors, 'The purchase was not retried because TallyPrime reported a created or altered voucher. Check the Purchase Register before retrying.'] };
  }
  if (!first.missingMaster) return { ...first, ...(createdMaster ? { createdMaster } : {}) };

  const missing = first.missingMaster;
  const stockNames = [...new Set((job.stock_items || []).map((item) => String(item.stock_item_name ?? item.name ?? '').trim()).filter(Boolean))];
  const requestedName = missing.requested_name || (missing.master_type === 'LEDGER'
    ? String(job.supplier_ledger_name ?? '').trim()
    : stockNames.length === 1 ? stockNames[0] : '');
  if (!requestedName) return { ...first, ...(createdMaster ? { createdMaster } : {}), errors: [...first.errors, 'TallyPrime reported a missing Stock Item but did not identify which purchase line; no master was created.'] };
  onActivity(`${missing.master_type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} not found: ${requestedName}`);
  const suggestions = await suggestTallyMasters(job, missing.master_type, fetchImpl);
  const resolution = {
    master_type: missing.master_type,
    status: 'NOT_FOUND',
    requested_name: requestedName.slice(0, 200),
    message: (first.errors.join('; ') || `${missing.master_type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} was not found in TallyPrime.`).slice(0, 2000),
    suggestions,
  };
  onActivity(`Purchase is waiting for ${missing.master_type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} resolution in PurchaseFlow.`);
  return { ...first, ...(createdMaster ? { createdMaster } : {}), masterResolution: resolution };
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
  if (!text) return { ok: false, created: 0, altered: 0, errors: ['TallyPrime returned an empty response.'], voucherNumber: null, missingMaster: null };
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
      return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: voucherNumber ? String(voucherNumber) : null, missingMaster: extractMissingMaster(errors) };
    } catch {
      return {
        ok: false,
        created: 0,
        altered: 0,
        errors: ['TallyPrime returned malformed JSON and did not confirm whether the purchase was added. Check TallyPrime’s Purchase Register before retrying. If the voucher is absent, switch the connection mode to JSONEx or XML (fallback), then retry.'],
        voucherNumber: null,
        missingMaster: null,
      };
    }
  }
  const tag = (name) => text.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'i'))?.[1]?.trim();
  const errors = extractLineErrors(text);
  const created = Number.parseInt(tag('CREATED') || '0', 10) || 0;
  const altered = Number.parseInt(tag('ALTERED') || '0', 10) || 0;
  if ((Number.parseInt(tag('ERRORS') || '0', 10) || 0) > 0 && errors.length === 0) errors.push('TallyPrime reported an import error.');
  return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: tag('LASTVCHID') || null, missingMaster: extractMissingMaster(errors) };
}

function makeResult(job, outcome) {
  const masterResult = outcome.masterResolution;
  const result = masterResult
    ? masterResult.status === 'CREATE_FAILED' ? 'MASTER_CREATE_FAILED' : 'MASTER_NOT_FOUND'
    : outcome.ok ? 'SUCCESS' : 'FAILED';
  return {
    purchase_id: job.purchase_id,
    idempotency_key: job.idempotency_key,
    ...(Number.isInteger(job.attempt_number) ? { attempt_number: job.attempt_number } : {}),
    result,
    tally_voucher_number: outcome.voucherNumber,
    tally_response: outcome.response ?? null,
    error_message: outcome.ok ? null : (outcome.errors || ['TallyPrime did not confirm the purchase.']).join('; ').slice(0, 2000),
    ...(masterResult ? { master_resolution: { ...masterResult, purchase_id: job.purchase_id, idempotency_key: job.idempotency_key } } : {}),
    ...(outcome.createdMaster ? { master_created: outcome.createdMaster } : {}),
    timestamp: new Date().toISOString(),
  };
}

function newRequestId() {
  return crypto.randomUUID();
}

module.exports = { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, parseTallyResponse, buildStockItemNamesRequest, buildStockItemImportRequest, buildLedgerImportRequest, buildLedgerNamesRequest, extractStockItems, extractLedgers, processPurchaseWithStockRecovery, makeResult, newRequestId };
