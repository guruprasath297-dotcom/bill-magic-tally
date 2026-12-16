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
const DEFAULT_STOCK_GROUP = 'Primary';

function safeResponsePreview(body) {
  return String(body ?? '').replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function xmlDocumentInfo(body) {
  const rawText = String(body ?? '');
  const withoutBom = rawText.replace(/^\uFEFF/, '');
  const sourceOffset = (offset) => offset + (rawText.length - withoutBom.length) + (withoutBom.length - withoutBom.trimStart().length);
  const text = withoutBom.trim();
  if (!text) return { valid: false, error: 'TallyPrime returned an empty response.', offset: 0 };

  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+[^<>]*)?\s*\/?>/g;
  const stack = [];
  let root = null;
  let rootOffset = 0;
  let rootCount = 0;
  let cursor = 0;
  let match;

  while ((match = tokenPattern.exec(text)) !== null) {
    const gap = text.slice(cursor, match.index);
    if (/[<>]/.test(gap) || (!stack.length && gap.trim())) {
      const malformedOffset = gap.search(/[<>]/);
      const textOffset = gap.search(/\S/);
      return { valid: false, error: 'TallyPrime returned malformed XML.', offset: sourceOffset(cursor + (malformedOffset >= 0 ? malformedOffset : textOffset)) };
    }
    const token = match[0];
    cursor = tokenPattern.lastIndex;

    if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!DOCTYPE')) continue;
    if (token.startsWith('<![CDATA[')) {
      if (!stack.length) return { valid: false, error: 'TallyPrime returned malformed XML.', offset: sourceOffset(match.index) };
      continue;
    }

    const closing = token.match(/^<\/([A-Za-z_][\w.:-]*)\s*>$/);
    if (closing) {
      if (stack.pop()?.name !== closing[1]) return { valid: false, error: 'TallyPrime returned malformed XML.', offset: sourceOffset(match.index) };
      continue;
    }

    const opening = token.match(/^<([A-Za-z_][\w.:-]*)(?:\s+[^<>]*)?\s*\/?>$/);
    if (!opening) return { valid: false, error: 'TallyPrime returned malformed XML.', offset: sourceOffset(match.index) };
    if (!stack.length) {
      root = opening[1];
      rootOffset = sourceOffset(match.index);
      rootCount += 1;
    }
    if (!/\/\s*>$/.test(token)) stack.push({ name: opening[1], offset: sourceOffset(match.index) });
  }

  const tail = text.slice(cursor);
  if (/[<>]/.test(tail) || (!stack.length && tail.trim()) || stack.length || rootCount !== 1) {
    return { valid: false, error: 'TallyPrime returned malformed XML.', offset: stack[stack.length - 1]?.offset ?? sourceOffset(cursor) };
  }

  if (!root || !['ENVELOPE', 'RESPONSE'].includes(root.toUpperCase())) {
    return { valid: false, error: 'TallyPrime returned an unexpected XML response.', offset: rootOffset };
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
  return { count: entries.length, name: names[0] || null, names };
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

function maskXmlComments(body) {
  return String(body ?? '').replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

function extractLineErrors(body) {
  return [...String(body ?? '').matchAll(/<LINEERROR(?:\s[^>]*)?>([\s\S]*?)<\/LINEERROR\s*>/gi)]
    .map((match) => decodeXmlText(String(match[1] ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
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

function normalizeTallyMasterName(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function buildStockItemNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Stock Item Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Stock Item Names"><TYPE>Stock Item</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>BaseUnits</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD><NATIVEMETHOD>HSNCode</NATIVEMETHOD><NATIVEMETHOD>Description</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function buildUnitNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Unit Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Unit Names"><TYPE>Unit</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function buildStockGroupNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Stock Group Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Stock Group Names"><TYPE>Stock Group</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

function buildLedgerNamesRequest(tallyCompany) {
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>PurchaseFlow Ledger Names</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="PurchaseFlow Ledger Names"><TYPE>Ledger</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD><NATIVEMETHOD>PartyGSTIN</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

const MASTER_SYNC_TYPES = [
  { type: 'STOCK_ITEM', tallyType: 'Stock Item', xmlTag: 'STOCKITEM', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'Parent', 'BaseUnits', 'HSNCode', 'Description', 'GSTRate', 'GSTDetails.*', 'HSNDetails.*'] },
  { type: 'LEDGER', tallyType: 'Ledger', xmlTag: 'LEDGER', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'Parent', 'PartyGSTIN'] },
  { type: 'UNIT', tallyType: 'Unit', xmlTag: 'UNIT', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'OriginalName', 'FormalName', 'DecimalPlaces'] },
  { type: 'STOCK_GROUP', tallyType: 'Stock Group', xmlTag: 'STOCKGROUP', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'Parent'] },
  { type: 'LEDGER_GROUP', tallyType: 'Group', xmlTag: 'GROUP', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'Parent'] },
  { type: 'GODOWN', tallyType: 'Godown', xmlTag: 'GODOWN', fields: ['Name', 'GUID', 'MasterID', 'AlterID', 'Parent'] },
];

function buildMasterCollectionRequest(masterType, tallyCompany, sinceAlterId = 0) {
  const spec = MASTER_SYNC_TYPES.find((item) => item.type === masterType);
  if (!spec) throw new Error(`Unsupported Tally master type: ${masterType}`);
  const cursor = Number(sinceAlterId);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('The Tally alteration cursor is invalid.');
  const company = typeof tallyCompany === 'string' && tallyCompany.trim()
    ? `<SVCURRENTCOMPANY>${xmlEscape(tallyCompany)}</SVCURRENTCOMPANY>`
    : '';
  const filter = cursor > 0 ? '<FILTERS>PurchaseFlowAltered</FILTERS>' : '';
  const formula = cursor > 0
    ? `&lt;SYSTEM TYPE="Formulae" NAME="PurchaseFlowAltered"&gt;$AlterID &gt; ${cursor}&lt;/SYSTEM&gt;`
    : '';
  const methods = spec.fields.map((field) => `<NATIVEMETHOD>${field}</NATIVEMETHOD>`).join('');
  const collectionName = `PurchaseFlow ${spec.type} Masters`;
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${collectionName}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION ISMODIFY="No" ISFIXED="No" ISINITIALIZE="Yes" ISOPTION="No" ISINTERNAL="No" NAME="${collectionName}"><TYPE>${spec.tallyType}</TYPE>${methods}${filter}</COLLECTION>${formula}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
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
  if (normalizeStockIdentity(parent) !== normalizeStockIdentity(DEFAULT_STOCK_GROUP)) throw new Error(`Stock Items must use the verified default Stock Group "${DEFAULT_STOCK_GROUP}".`);
  const escapedName = xmlEscape(name);
  const gstRate = item.gst_rate == null ? null : Number(item.gst_rate);
  if (gstRate != null && (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100)) throw new Error('The approved GST rate must be between 0 and 100.');
  const date = String(item.applicable_from ?? '').replace(/-/g, '');
  if (date && !/^\d{8}$/.test(date)) throw new Error('The GST applicable date must be a valid YYYYMMDD date.');
  const hsn = String(item.hsn_code ?? '').trim();
  const description = String(item.description ?? '').trim();
  const taxability = String(item.taxability ?? 'Taxable');
  if (gstRate != null && !['Taxable', 'Exempt', 'Nil Rated', 'Non-GST'].includes(taxability)) throw new Error('Choose a valid Tally taxability value.');
  if (gstRate != null && taxability !== 'Taxable' && gstRate !== 0) throw new Error('Only Taxable items can have a non-zero GST rate.');
  const effectiveDate = date || new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const taxableRate = taxability === 'Taxable' ? gstRate ?? 0 : 0;
  const tax = gstRate == null ? '' : `<GSTAPPLICABLE>${taxability === 'Non-GST' ? 'Not Applicable' : 'Applicable'}</GSTAPPLICABLE><GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY><GSTDETAILS.LIST><APPLICABLEFROM>${effectiveDate}</APPLICABLEFROM><CALCULATIONTYPE>On Value</CALCULATIONTYPE><SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS>${hsn ? `<HSNCODE>${xmlEscape(hsn)}</HSNCODE>` : ''}<TAXABILITY>${taxability}</TAXABILITY><ISREVERSECHARGEAPPLICABLE>No</ISREVERSECHARGEAPPLICABLE><TYPEOFSUPPLY>Goods</TYPEOFSUPPLY><GSTINELIGIBLEITC>No</GSTINELIGIBLEITC><STATEWISEDETAILS.LIST><STATENAME>~[~ Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Central Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate / 2}</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>State Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate / 2}</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${taxableRate}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`;
  const hsnDetails = hsn ? `<HSNDETAILS.LIST><APPLICABLEFROM>${effectiveDate}</APPLICABLEFROM><HSNCODE>${xmlEscape(hsn)}</HSNCODE><SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS></HSNDETAILS.LIST>` : '';
  const descriptionDetails = description ? `<DESCRIPTION.LIST><DESCRIPTION>${xmlEscape(description)}</DESCRIPTION></DESCRIPTION.LIST>` : '';
  return masterImportEnvelope(`<STOCKITEM Action="Create"><NAME>${escapedName}</NAME><PARENT>${xmlEscape(parent)}</PARENT><BASEUNITS>${xmlEscape(unit)}</BASEUNITS><NAME.LIST TYPE="String"><NAME>${escapedName}</NAME></NAME.LIST>${descriptionDetails}${tax}${hsnDetails}</STOCKITEM>`, tallyCompany);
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

function xmlTagValue(contents, tag) {
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const value = String(contents ?? '').match(new RegExp(`<${escapedTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapedTag}\\s*>`, 'i'))?.[1];
  return value == null ? '' : decodeXmlText(value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function parseAlterId(contents) {
  const raw = xmlTagValue(contents, 'ALTERID');
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function extractStockGstRate(contents) {
  const rates = [...String(contents ?? '').matchAll(/<GSTRATE(?:\s[^>]*)?>([\s\S]*?)<\/GSTRATE\s*>/gi)]
    .map((match) => Number.parseFloat(String(match[1]).replace(/<[^>]+>/g, ' ').trim()))
    .filter((rate) => Number.isFinite(rate) && rate >= 0 && rate <= 100);
  return rates.length ? Math.max(...rates) : null;
}

function extractStockItems(body) {
  const items = [];
  const entries = /<STOCKITEM\b([^>]*)>([\s\S]*?)<\/STOCKITEM\s*>/gi;
  for (const match of maskXmlComments(body).matchAll(entries)) {
    const attributes = match[1];
    const contents = match[2];
    const attributeName = attributes.match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const elementName = contents.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const unit = xmlTagValue(contents, 'BASEUNITS');
    const parent = xmlTagValue(contents, 'PARENT');
    const hsn = xmlTagValue(contents, 'HSNCODE');
    const description = xmlTagValue(contents, 'DESCRIPTION');
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) items.push({
      name,
      unit: unit || null,
      parent: parent || null,
      base_unit: unit || null,
      parent_group: parent || null,
      hsn_code: hsn || null,
      gst_rate: extractStockGstRate(contents),
      description: description || null,
      tally_guid: xmlTagValue(contents, 'GUID') || null,
      alter_id: parseAlterId(contents),
    });
  }
  return items;
}

function extractEntityNames(body, tagName) {
  const names = [];
  const entries = new RegExp(`<${tagName}\\b([^>]*?)(?:\\s*\\/\\s*>|>([\\s\\S]*?)<\\/${tagName}\\s*>)`, 'gi');
  for (const match of String(body ?? '').matchAll(entries)) {
    const attributeName = match[1].match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const elementName = match[2]?.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) names.push(name);
  }
  return [...new Set(names)];
}

function extractLedgers(body) {
  const ledgers = [];
  const entries = /<LEDGER\b([^>]*)>([\s\S]*?)<\/LEDGER\s*>/gi;
  for (const match of maskXmlComments(body).matchAll(entries)) {
    const attributeName = match[1].match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const contents = match[2];
    const elementName = xmlTagValue(contents, 'NAME');
    const parent = xmlTagValue(contents, 'PARENT');
    const gstin = xmlTagValue(contents, 'PARTYGSTIN');
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (name) ledgers.push({
      name, parent: parent || null, parent_group: parent || null, gstin: gstin || null,
      tally_guid: xmlTagValue(contents, 'GUID') || null, alter_id: parseAlterId(contents),
    });
  }
  return ledgers;
}

async function postXml(port, body, fetchImpl, timeoutMs = 15_000) {
  const url = `http://127.0.0.1:${port}`;
  const headers = { 'content-type': 'text/xml; charset=utf-8', accept: 'application/xml, text/xml' };
  const requestStartedAt = new Date().toISOString();
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    text,
    request: { url, method: 'POST', headers, body, startedAt: requestStartedAt },
    responseReceivedAt: new Date().toISOString(),
    responseContentType: response.headers?.get?.('content-type') ?? null,
  };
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

async function readTallyNames(port, kind, tallyCompany, fetchImpl) {
  const request = kind === 'unit' ? buildUnitNamesRequest(tallyCompany) : buildStockGroupNamesRequest(tallyCompany);
  const label = kind === 'unit' ? 'unit' : 'Stock Group';
  const entityTag = kind === 'unit' ? 'UNIT' : 'STOCKGROUP';
  const response = await postXml(port, request, fetchImpl);
  if (!response.ok) {
    const preview = safeResponsePreview(response.text);
    throw new Error(`TallyPrime ${label} lookup returned HTTP ${response.status}.${preview ? ` Response: ${preview}` : ''}`);
  }
  const xml = xmlDocumentInfo(response.text);
  if (!xml.valid) throw new Error(`${xml.error}${safeResponsePreview(response.text) ? ` Response: ${safeResponsePreview(response.text)}` : ''}`);
  const errors = extractLineErrors(response.text);
  if (errors.length) throw new Error(`TallyPrime ${label} lookup failed: ${errors.join('; ')}`);
  const status = extractImportStatus(response.text);
  if (status !== '1') throw new Error(`TallyPrime did not confirm the ${label} lookup${status ? ` (status ${status})` : ''}.`);
  return extractEntityNames(response.text, entityTag);
}

function extractMasterRows(body, masterType) {
  if (masterType === 'STOCK_ITEM') return extractStockItems(body);
  if (masterType === 'LEDGER') return extractLedgers(body);
  const spec = MASTER_SYNC_TYPES.find((item) => item.type === masterType);
  if (!spec) throw new Error(`Unsupported Tally master type: ${masterType}`);
  const entries = new RegExp(`<${spec.xmlTag}\\b([^>]*)>([\\s\\S]*?)<\\/${spec.xmlTag}\\s*>`, 'gi');
  const rows = [];
  for (const match of maskXmlComments(body).matchAll(entries)) {
    const attributes = match[1];
    const contents = match[2];
    const attributeName = attributes.match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const name = decodeXmlText(attributeName || xmlTagValue(contents, 'NAME')).trim();
    if (!name) continue;
    const row = {
      name,
      parent_group: xmlTagValue(contents, 'PARENT') || null,
      tally_guid: xmlTagValue(contents, 'GUID') || null,
      alter_id: parseAlterId(contents),
    };
    if (masterType === 'UNIT') {
      const formalName = xmlTagValue(contents, 'FORMALNAME') || xmlTagValue(contents, 'ORIGINALNAME');
      const decimalPlaces = Number.parseInt(xmlTagValue(contents, 'DECIMALPLACES'), 10);
      Object.assign(row, {
        formal_name: formalName || null,
        decimal_places: Number.isInteger(decimalPlaces) && decimalPlaces >= 0 && decimalPlaces <= 8 ? decimalPlaces : 0,
      });
    }
    rows.push(row);
  }
  return rows;
}

function countMasterXmlRows(body, masterType) {
  const spec = MASTER_SYNC_TYPES.find((item) => item.type === masterType);
  if (!spec) throw new Error(`Unsupported Tally master type: ${masterType}`);
  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+[^<>]*)?\s*\/?>/g;
  let count = 0;
  for (const match of String(body ?? '').matchAll(tokenPattern)) {
    const qualifiedName = match[0].match(/^<([A-Za-z_][\w.:-]*)/)?.[1];
    if (!qualifiedName) continue;
    const localName = qualifiedName.split(':').at(-1);
    if (localName?.toUpperCase() === spec.xmlTag.toUpperCase()) count += 1;
  }
  return count;
}

function createXmlLocationLookup(text) {
  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') lineStarts.push(index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - lineStarts[low] + 1 };
  };
}

function inspectUnpairedMasterElements(body, masterType) {
  const spec = MASTER_SYNC_TYPES.find((item) => item.type === masterType);
  if (!spec) throw new Error(`Unsupported Tally master type: ${masterType}`);
  const text = String(body ?? '');
  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+[^<>]*)?\s*\/?>/g;
  const actualStartTags = [];
  for (const match of text.matchAll(tokenPattern)) {
    const qualifiedName = match[0].match(/^<([A-Za-z_][\w.:-]*)/)?.[1];
    if (!qualifiedName || qualifiedName.split(':').at(-1)?.toUpperCase() !== spec.xmlTag.toUpperCase()) continue;
    actualStartTags.push({
      offset: match.index ?? 0,
      namespacePrefixed: qualifiedName.includes(':'),
      selfClosing: /\/\s*>$/.test(match[0]),
    });
  }
  const parserPattern = new RegExp(`<${spec.xmlTag}\\b[^>]*>[\\s\\S]*?<\\/${spec.xmlTag}\\s*>`, 'gi');
  const parserStartOffsets = new Set([...maskXmlComments(text).matchAll(parserPattern)].map((match) => match.index ?? 0));
  return actualStartTags.filter((tag) => tag.namespacePrefixed || tag.selfClosing || !parserStartOffsets.has(tag.offset));
}

async function captureStockItemExportDiagnostic(onExportDiagnostic, diagnostic) {
  try {
    await onExportDiagnostic(diagnostic);
  } catch {
    // A local diagnostic write must not turn a rejected export into a successful one.
  }
}

function inspectStockItemExport(body, parsedRowCount) {
  const text = String(body ?? '');
  const parserText = maskXmlComments(text);
  const locate = createXmlLocationLookup(text);
  const rawTagPattern = /<STOCKITEM\b/gi;
  const rawTagMatches = [...text.matchAll(rawTagPattern)].map((match, index) => ({
    offset: match.index ?? 0,
    tag_match_index: index + 1,
  }));
  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+[^<>]*)?\s*\/?>/g;
  const xmlStartTags = [];
  for (const match of text.matchAll(tokenPattern)) {
    const token = match[0];
    const qualifiedName = token.match(/^<([A-Za-z_][\w.:-]*)/)?.[1];
    if (!qualifiedName || qualifiedName.split(':').at(-1)?.toUpperCase() !== 'STOCKITEM') continue;
    const offset = match.index ?? 0;
    xmlStartTags.push({
      offset,
      tag: token,
      qualified_name: qualifiedName,
      namespace_prefix: qualifiedName.includes(':') ? qualifiedName.split(':').slice(0, -1).join(':') : null,
      self_closing: /\/\s*>$/.test(token),
      ...locate(offset),
    });
  }

  const xmlStartOffsets = new Map(xmlStartTags.map((tag, index) => [tag.offset, index + 1]));
  const pairedStartOffsets = new Set();
  const skippedRecords = [];
  const pairedPattern = /<STOCKITEM\b([^>]*)>([\s\S]*?)<\/STOCKITEM\s*>/gi;
  let pairedElementCount = 0;
  for (const match of parserText.matchAll(pairedPattern)) {
    pairedElementCount += 1;
    const offset = match.index ?? 0;
    pairedStartOffsets.add(offset);
    const attributes = match[1];
    const contents = match[2];
    const attributeName = attributes.match(/\bNAME\s*=\s*(["'])(.*?)\1/i)?.[2];
    const elementName = contents.match(/<NAME(?:\s[^>]*)?>([\s\S]*?)<\/NAME\s*>/i)?.[1];
    const name = decodeXmlText(attributeName || elementName || '').trim();
    if (!name) {
      const location = locate(offset);
      skippedRecords.push({
        record_index: xmlStartOffsets.get(offset) ?? pairedElementCount,
        ...location,
        reason: 'Paired STOCKITEM element has no non-empty NAME attribute or NAME element.',
        opening_tag: match[0].slice(0, match[0].indexOf('>') + 1).slice(0, 300),
      });
    }
  }

  const unmatchedStartTags = xmlStartTags.flatMap((tag, index) => pairedStartOffsets.has(tag.offset) && !tag.namespace_prefix && !tag.self_closing ? [] : [{
    record_index: index + 1,
    line: tag.line,
    column: tag.column,
    reason: tag.namespace_prefix
      ? `Namespace-prefixed ${tag.qualified_name} is not recognized by the Bridge record parser.`
      : tag.self_closing
        ? 'Self-closing STOCKITEM tag is not paired by the Bridge parser.'
        : 'STOCKITEM start tag is not paired with a closing tag by the Bridge parser.',
    opening_tag: tag.tag.slice(0, 300),
  }]);
  const xmlStartOffsetsSet = new Set(xmlStartTags.filter((tag) => !tag.namespace_prefix).map((tag) => tag.offset));
  const nonElementTagMatches = rawTagMatches.flatMap((match) => xmlStartOffsetsSet.has(match.offset) ? [] : [{
    tag_match_index: match.tag_match_index,
    ...locate(match.offset),
    reason: 'The current raw-tag counter matched STOCKITEM-shaped text outside an XML element token.',
    context: text.slice(Math.max(0, match.offset - 80), Math.min(text.length, match.offset + 220)),
  }]);

  return {
    raw_regex_start_tag_count: rawTagMatches.length,
    xml_start_element_count: xmlStartTags.length,
    unprefixed_start_element_count: xmlStartTags.filter((tag) => !tag.namespace_prefix).length,
    namespace_prefixed_start_tags: xmlStartTags.flatMap((tag, index) => !tag.namespace_prefix ? [] : [{
      record_index: index + 1,
      namespace_prefix: tag.namespace_prefix,
      qualified_name: tag.qualified_name,
      line: tag.line,
      column: tag.column,
      opening_tag: tag.tag.slice(0, 300),
    }]),
    paired_element_count: pairedElementCount,
    parsed_row_count: parsedRowCount,
    skipped_records: skippedRecords,
    unmatched_start_tags: unmatchedStartTags,
    non_element_tag_matches: nonElementTagMatches,
  };
}

async function readTallyMasterSet(port, masterType, tallyCompany, sinceAlterId, fetchImpl = globalThis.fetch, onExportDiagnostic = () => {}) {
  const request = buildMasterCollectionRequest(masterType, tallyCompany, sinceAlterId);
  const response = await postXml(port, request, fetchImpl, 120_000);
  if (!response.ok) throw new Error(`TallyPrime ${masterType.replaceAll('_', ' ')} export returned HTTP ${response.status}.${safeResponsePreview(response.text) ? ` ${safeResponsePreview(response.text)}` : ''}`);
  const xml = xmlDocumentInfo(response.text);
  if (!xml.valid) {
    if (masterType === 'STOCK_ITEM') {
      const location = createXmlLocationLookup(response.text)(xml.offset ?? 0);
      await captureStockItemExportDiagnostic(onExportDiagnostic, {
        captured_at: new Date().toISOString(),
        master_type: masterType,
        company: tallyCompany,
        port,
        stage: 'XML_INVALID',
        xml_validation: { valid: false, error: xml.error, ...location },
        counts: inspectStockItemExport(response.text, null),
        request: response.request,
        response: {
          http_status: response.status,
          content_type: response.responseContentType,
          received_at: response.responseReceivedAt,
          body: response.text,
        },
      });
    }
    throw new Error(`${xml.error} Tally response: HTTP ${response.status}; XML validation failed; STATUS=${extractImportStatus(response.text) ?? 'missing'}.`);
  }
  const errors = extractLineErrors(response.text);
  if (errors.length) throw new Error(`TallyPrime ${masterType.replaceAll('_', ' ')} export failed: ${errors.join('; ')}`);
  const status = extractImportStatus(response.text);
  const errorCount = extractReportedErrorCount(response.text, errors.length);
  const records = extractMasterRows(response.text, masterType);
  const xmlRowCount = countMasterXmlRows(response.text, masterType);
  const evidence = `HTTP ${response.status}; STATUS=${status ?? 'missing'}; ERRORS=${errorCount}; parsed ${records.length}/${xmlRowCount} ${masterType.replaceAll('_', ' ')} rows`;
  if (errorCount > 0) throw new Error(`TallyPrime ${masterType.replaceAll('_', ' ')} export reported ${errorCount} error(s). ${evidence}.`);
  const stockAnalysis = masterType === 'STOCK_ITEM' ? inspectStockItemExport(response.text, records.length) : null;
  const unpairedMasterElements = masterType === 'STOCK_ITEM'
    ? stockAnalysis?.unmatched_start_tags ?? []
    : inspectUnpairedMasterElements(response.text, masterType);
  const unparsedRecords = records.length !== xmlRowCount || unpairedMasterElements.length > 0
    || (!!stockAnalysis && stockAnalysis.skipped_records.length > 0);
  const unparsedStockItem = !!stockAnalysis && (stockAnalysis.skipped_records.length > 0
    || stockAnalysis.unmatched_start_tags.length > 0
    || records.length !== xmlRowCount);
  const counterDisagrees = !!stockAnalysis && stockAnalysis.raw_regex_start_tag_count !== stockAnalysis.xml_start_element_count;
  if (masterType === 'STOCK_ITEM' && (unparsedStockItem || counterDisagrees)) {
    await captureStockItemExportDiagnostic(onExportDiagnostic, {
      captured_at: new Date().toISOString(),
      master_type: masterType,
      company: tallyCompany,
      port,
      stage: unparsedStockItem ? 'ROW_COUNT_MISMATCH' : 'RAW_COUNTER_DISAGREEMENT',
      xml_validation: { valid: true, error: null, line: null, column: null },
      counts: stockAnalysis,
      request: response.request,
      response: {
        http_status: response.status,
        content_type: response.responseContentType,
        received_at: response.responseReceivedAt,
        body: response.text,
      },
    });
  }
  if (unparsedRecords) {
    throw new Error(`TallyPrime returned an incomplete ${masterType.replaceAll('_', ' ')} export: some records could not be read. ${evidence}.`);
  }
  if (status !== '1' && !(status == null && records.length > 0)) {
    throw new Error(`TallyPrime did not confirm the ${masterType.replaceAll('_', ' ')} export. ${evidence}. No saved records were changed.`);
  }
  const maxAlterId = records.reduce((max, row) => Math.max(max, row.alter_id ?? 0), 0);
  return { records, maxAlterId, statusConfirmed: status === '1' };
}

async function synchronizeTallyMasters(job, fetchImpl, sendCloudEvent, onActivity = () => {}, onExportDiagnostic = () => {}) {
  if (!job || !job.id || !['FULL', 'INCREMENTAL'].includes(job.sync_mode) || !job.company) {
    throw new Error('PurchaseFlow sent an incomplete Tally master synchronization request.');
  }
  const port = normalizeTallyPort(job.port);
  const sinceAlterId = job.sync_mode === 'INCREMENTAL' ? Number(job.since_alter_id) || 0 : 0;
  let maxAlterId = sinceAlterId;
  const counts = {};
  let totalNew = 0;
  let totalUpdated = 0;

  for (const spec of MASTER_SYNC_TYPES) {
    onActivity(`Reading ${spec.type.replaceAll('_', ' ').toLowerCase()} from ${job.company}.`);
    try {
      await sendCloudEvent({ event: 'type_start', run_id: job.id, master_type: spec.type });
      const result = await readTallyMasterSet(port, spec.type, job.company, sinceAlterId, fetchImpl, onExportDiagnostic);
      if (!result.statusConfirmed) onActivity(`${spec.type.replaceAll('_', ' ')} returned ${result.records.length} complete, parseable records without a STATUS field; validating record data instead of accepting HTTP alone.`);
      for (let offset = 0; offset < result.records.length; offset += 200) {
        const acknowledgement = await sendCloudEvent({ event: 'batch', run_id: job.id, master_type: spec.type, records: result.records.slice(offset, offset + 200) });
        totalNew += Number(acknowledgement?.records_new ?? 0);
        totalUpdated += Number(acknowledgement?.records_updated ?? 0);
      }
      await sendCloudEvent({ event: 'type_complete', run_id: job.id, master_type: spec.type, count: result.records.length, max_alter_id: result.maxAlterId });
      counts[spec.type] = result.records.length;
      maxAlterId = Math.max(maxAlterId, result.maxAlterId);
    } catch (error) {
      const message = error instanceof Error ? error.message : `TallyPrime ${spec.type.replaceAll('_', ' ')} export failed.`;
      try {
        await sendCloudEvent({ event: 'type_failed', run_id: job.id, master_type: spec.type, message: message.slice(0, 2000) });
      } catch { /* The run will be recoverable after its Bridge lease expires. */ }
      throw new Error(message);
    }
  }

  await sendCloudEvent({ event: 'complete', run_id: job.id, max_alter_id: maxAlterId });
  return { counts, maxAlterId, recordsSaved: totalNew, recordsUpdated: totalUpdated };
}

async function createApprovedMaster(job, action, fetchImpl, onActivity = () => {}) {
  const port = normalizeTallyPort(job.port);
  const configuredCompany = typeof job.tally_company === 'string' ? job.tally_company.trim() : '';
  const type = action.master_type;
  const name = String(action.master_name ?? '').trim();
  if (!configuredCompany) {
    return { ok: false, error: 'The Tally company is not configured in PurchaseFlow. Select the correct company before creating this master.', response: null };
  }
  const tallyCompany = configuredCompany || null;
  if (type === 'STOCK_ITEM' && normalizeStockIdentity(action.parent_group) !== normalizeStockIdentity(DEFAULT_STOCK_GROUP)) {
    return { ok: false, error: `PurchaseFlow can create Stock Items only under the verified default Stock Group "${DEFAULT_STOCK_GROUP}". No Stock Item was created.`, response: null };
  }
  const requestedUnit = String(action.unit ?? '').trim();
  const expected = type === 'STOCK_ITEM'
    ? {
      name, unit: requestedUnit, parent: DEFAULT_STOCK_GROUP,
      ...(String(action.hsn_code ?? '').trim() ? { hsn_code: String(action.hsn_code).trim() } : {}),
      ...(String(action.description ?? '').trim() ? { description: String(action.description).trim() } : {}),
    }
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
  const normalizedName = normalizeTallyMasterName(name);
  const sameName = existing.filter((row) => normalizeTallyMasterName(row.name) === normalizedName);
  if (sameName.length > 1) return { ok: false, error: `TallyPrime returned more than one master matching "${name}". No duplicate was created.`, response: null };
  const exact = sameName[0];
  if (type === 'LEDGER' && expected.gstin) {
    const sameGstin = existing.filter((row) =>
      normalizeTallyMasterName(row.parent) === normalizeTallyMasterName('Sundry Creditors') &&
      String(row.gstin ?? '').replace(/\s/g, '').toUpperCase() === String(expected.gstin).replace(/\s/g, '').toUpperCase(),
    );
    const conflicting = sameGstin.find((row) => normalizeTallyMasterName(row.name) !== normalizedName);
    if (conflicting) {
      return { ok: false, error: `A Sundry Creditors Ledger with this GSTIN already exists as "${conflicting.name}". Select that existing Ledger instead; no duplicate was created.`, response: null };
    }
  }
  if (exact) {
    const matches = type === 'STOCK_ITEM'
      ? normalizeStockIdentity(exact.unit) === normalizeStockIdentity(expected.unit) && normalizeStockIdentity(exact.parent) === normalizeStockIdentity(expected.parent)
        && (!expected.hsn_code || normalizeStockIdentity(exact.hsn_code) === normalizeStockIdentity(expected.hsn_code))
        && (!expected.description || normalizeStockIdentity(exact.description) === normalizeStockIdentity(expected.description))
      : normalizeStockIdentity(exact.parent) === normalizeStockIdentity(expected.parent) && (!expected.gstin || normalizeStockIdentity(exact.gstin) === normalizeStockIdentity(expected.gstin));
    if (!matches) return { ok: false, error: `TallyPrime already has a name-matching master "${exact.name}" with different group, unit, HSN, description, or GSTIN details. No duplicate or alteration was attempted.`, response: null };
    onActivity(`${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} "${name}" already exists with the approved details; duplicate creation skipped.`);
    return { ok: true, created: false, master: type === 'STOCK_ITEM'
      ? { ...expected, name: exact.name, master_name: exact.name, unit: exact.unit, parent: exact.parent, parent_group: exact.parent, tally_guid: exact.tally_guid || undefined, ...(exact.hsn_code ? { hsn_code: exact.hsn_code } : {}), ...(exact.description ? { description: exact.description } : {}), master_type: type }
      : { ...expected, name: exact.name, master_name: exact.name, parent: exact.parent, parent_group: exact.parent, gstin: exact.gstin || null, tally_guid: exact.tally_guid || undefined, master_type: type } };
  }

  let stockItemAction = action;
  if (type === 'STOCK_ITEM') {
    let units;
    try {
      units = await readTallyNames(port, 'unit', tallyCompany, fetchImpl);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not verify the selected unit in TallyPrime.', response: null };
    }
    const matchingUnit = units.find((unit) => normalizeStockIdentity(unit) === normalizeStockIdentity(requestedUnit));
    if (!matchingUnit) {
      return { ok: false, error: `Unit '${requestedUnit}' does not exist in TallyPrime. Please create this unit in TallyPrime first and try again.`, response: null };
    }
    let groups;
    try {
      groups = await readTallyNames(port, 'stock_group', tallyCompany, fetchImpl);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not verify the default Stock Group in TallyPrime.', response: null };
    }
    const defaultGroup = groups.find((group) => normalizeStockIdentity(group) === normalizeStockIdentity(DEFAULT_STOCK_GROUP));
    if (!defaultGroup) {
      return { ok: false, error: `The default Stock Group "${DEFAULT_STOCK_GROUP}" is not available in the selected TallyPrime company. Create it in TallyPrime, then try again. No Stock Item was created.`, response: null };
    }
    stockItemAction = { ...action, unit: matchingUnit, parent_group: defaultGroup };
    expected.unit = matchingUnit;
    expected.parent = defaultGroup;
  }

  let requestBody;
  try {
    requestBody = type === 'STOCK_ITEM' ? buildStockItemImportRequest(stockItemAction, tallyCompany) : buildLedgerImportRequest(action, tallyCompany);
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
  let verifiedMaster;
  try {
    const verified = await readTallyMasters(port, type, tallyCompany, fetchImpl);
    verifiedMaster = verified.find((row) => normalizeTallyMasterName(row.name) === normalizedName);
    const matches = verifiedMaster && (type === 'STOCK_ITEM'
      ? normalizeStockIdentity(verifiedMaster.unit) === normalizeStockIdentity(expected.unit) && normalizeStockIdentity(verifiedMaster.parent) === normalizeStockIdentity(expected.parent)
        && (!expected.hsn_code || normalizeStockIdentity(verifiedMaster.hsn_code) === normalizeStockIdentity(expected.hsn_code))
        && (!expected.description || normalizeStockIdentity(verifiedMaster.description) === normalizeStockIdentity(expected.description))
      : normalizeStockIdentity(verifiedMaster.parent) === normalizeStockIdentity(expected.parent) && (!expected.gstin || normalizeStockIdentity(verifiedMaster.gstin) === normalizeStockIdentity(expected.gstin)));
    if (!matches) return { ok: false, error: `TallyPrime did not confirm the approved ${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} with the exact group and details after import.`, response: createResponse.text };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'TallyPrime could not verify the approved master after import.', response: createResponse.text };
  }
  onActivity(`TallyPrime confirmed the approved ${type === 'STOCK_ITEM' ? 'Stock Item' : 'Ledger'} "${name}".`);
  return { ok: true, created: true, master: type === 'STOCK_ITEM'
    ? { ...expected, ...stockItemAction, name: verifiedMaster.name, master_name: verifiedMaster.name, tally_guid: verifiedMaster.tally_guid || undefined, master_type: type }
    : { ...expected, ...action, name: verifiedMaster.name, master_name: verifiedMaster.name, tally_guid: verifiedMaster.tally_guid || undefined, master_type: type } };
}

async function processApprovedMasterAction(job, action, fetchImpl = globalThis.fetch, onActivity = () => {}) {
  try {
    const result = await createApprovedMaster(job, action, fetchImpl, onActivity);
    if (!result.ok) return { ok: false, error_message: String(result.error || 'TallyPrime did not confirm the requested master.').slice(0, 2000) };
    return { ok: true, master: result.master };
  } catch (error) {
    return { ok: false, error_message: (error instanceof Error ? error.message : 'TallyPrime master creation failed.').slice(0, 2000) };
  }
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
  return {
    ok: false, created: 0, altered: 0, errors: [`${prefix}${message}`], voucherNumber: null, response: null, missingMaster: null,
    ...(error && typeof error === 'object' && error.tallyDiagnostic ? { diagnostic: error.tallyDiagnostic } : {}),
  };
}

const MAX_TALLY_RESPONSE_CHARS = 200_000;

async function sendPurchaseImport(job, fetchImpl) {
  const port = normalizeTallyPort(job.port);
  const diagnostic = {
    host: '127.0.0.1', port, connectionStatus: 'UNKNOWN', httpStatus: null,
    requestStartedAt: new Date().toISOString(), responseReceivedAt: null,
    requestPayload: String(job.payload ?? ''), responseTruncated: false,
  };
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}`, {
      method: 'POST',
      headers: { 'content-type': job.mode === 'XML' ? 'text/xml; charset=utf-8' : 'application/json; charset=utf-8', accept: 'application/xml, text/xml, application/json' },
      body: job.payload,
      signal: AbortSignal.timeout(60_000),
    });
    diagnostic.httpStatus = response.status;
    diagnostic.connectionStatus = 'CONNECTED';
    const responseText = await response.text();
    diagnostic.responseReceivedAt = new Date().toISOString();
    const parsed = parseTallyResponse(responseText);
    if (!response.ok) {
      parsed.ok = false;
      parsed.errors.unshift(`TallyPrime returned HTTP ${response.status}.${safeResponsePreview(responseText) ? ` Response: ${safeResponsePreview(responseText)}` : ''}`);
    }
    const responseTruncated = responseText.length > MAX_TALLY_RESPONSE_CHARS;
    diagnostic.responseTruncated = responseTruncated;
    if (responseTruncated) {
      parsed.ok = false;
      parsed.summary.response_truncated = true;
      parsed.errors.push(`TallyPrime's raw response exceeded ${MAX_TALLY_RESPONSE_CHARS} characters and was truncated; check the Purchase Register before retrying.`);
    }
    return {
      ...parsed,
      response: responseText.slice(0, MAX_TALLY_RESPONSE_CHARS),
      diagnostic,
      ...(responseTruncated ? { responseTruncated: true } : {}),
    };
  } catch (error) {
    diagnostic.connectionStatus = diagnostic.httpStatus == null ? 'FAILED' : 'CONNECTED';
    diagnostic.responseReceivedAt = new Date().toISOString();
    if (error && typeof error === 'object') error.tallyDiagnostic = diagnostic;
    throw error;
  }
}

function quantityWithUnit(value, unit) {
  const text = String(value ?? '').trim();
  const quantity = text.replace(/\s+[^\s]+$/, '').trim() || text;
  return `${quantity} ${unit}`.trim();
}

function rateWithUnit(value, unit) {
  const text = String(value ?? '').trim();
  const rate = text.includes('/') ? text.slice(0, text.lastIndexOf('/')).trim() : text;
  return `${rate}/${unit}`;
}

function withStockItemUnit(payload, mode, stockItemName, unit) {
  const target = normalizeStockIdentity(stockItemName);
  let matches = 0;
  if (mode === 'XML') {
    const entries = /<ALLINVENTORYENTRIES\.LIST\b[^>]*>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST\s*>/gi;
    const updated = String(payload).replace(entries, (entry) => {
      const name = entry.match(/<STOCKITEMNAME(?:\s[^>]*)?>([\s\S]*?)<\/STOCKITEMNAME\s*>/i)?.[1];
      if (normalizeStockIdentity(decodeXmlText(name || '')) !== target) return entry;
      matches += 1;
      const replaceTag = (tag, transform) => entry.replace(new RegExp(`(<${tag}(?:\\s[^>]*)?>)([\\s\\S]*?)(</${tag}\\s*>)`, 'i'), (_all, start, value, end) => `${start}${xmlEscape(transform(decodeXmlText(value)))}${end}`);
      return replaceTag('RATE', (value) => rateWithUnit(value, unit))
        .replace(/<ACTUALQTY(?:\s[^>]*)?>([\s\S]*?)<\/ACTUALQTY\s*>/i, (_all, value) => `<ACTUALQTY>${xmlEscape(quantityWithUnit(decodeXmlText(value), unit))}</ACTUALQTY>`)
        .replace(/<BILLEDQTY(?:\s[^>]*)?>([\s\S]*?)<\/BILLEDQTY\s*>/i, (_all, value) => `<BILLEDQTY>${xmlEscape(quantityWithUnit(decodeXmlText(value), unit))}</BILLEDQTY>`);
    });
    if (matches === 0) throw new Error(`The pending voucher has no line for Stock Item "${stockItemName}". It was not sent to TallyPrime.`);
    return updated;
  }
  if (mode !== 'JSON' && mode !== 'JSONEX') throw new Error('The pending voucher uses an unsupported format and was not sent to TallyPrime.');
  const data = JSON.parse(String(payload));
  const visit = (value) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const entries = Object.entries(value);
    const stockName = entries.find(([key]) => key.toLowerCase() === 'stockitemname')?.[1];
    if (typeof stockName === 'string' && normalizeStockIdentity(stockName) === target) {
      matches += 1;
      for (const [key, current] of entries) {
        const normalizedKey = key.toLowerCase();
        if (normalizedKey === 'billedqty' || normalizedKey === 'actualqty') value[key] = quantityWithUnit(current, unit);
        if (normalizedKey === 'rate') value[key] = rateWithUnit(current, unit);
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(data);
  if (matches === 0) throw new Error(`The pending voucher has no line for Stock Item "${stockItemName}". It was not sent to TallyPrime.`);
  return JSON.stringify(data);
}

async function processPurchaseWithStockRecovery(job, fetchImpl = globalThis.fetch, onActivity = () => {}) {
  let createdMaster = null;
  let resolvedMaster = null;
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
    resolvedMaster = created.master;
    if (created.created || created.master.master_type === 'STOCK_ITEM') createdMaster = created.master;
  }
  let voucherJob = job;
  if (resolvedMaster?.master_type === 'STOCK_ITEM') {
    try {
      voucherJob = { ...job, payload: withStockItemUnit(job.payload, job.mode, resolvedMaster.name || resolvedMaster.master_name, resolvedMaster.unit) };
    } catch (error) {
      return {
        ok: false, created: 0, altered: 0,
        errors: [`TallyPrime confirmed the Stock Item, but the original purchase could not be resumed: ${error instanceof Error ? error.message : 'the unit could not be applied.'}`],
        voucherNumber: null, response: null, missingMaster: null, createdMaster,
      };
    }
  }
  let first;
  try {
    first = await sendPurchaseImport(voucherJob, fetchImpl);
  } catch (error) {
    return { ...importFailure(error), ...(createdMaster ? { createdMaster } : {}) };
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
  return { running: true, status: 'CONNECTED', company: companies.name, companies: companies.names, companyCount: companies.count, version: null, port: boundedPort, httpStatus: response.status, error: null, message: detail };
}

function normalizedVoucherNumber(value) {
  const text = String(value ?? '').trim();
  return !text || /^0+$/.test(text) ? null : text;
}

function importResult(fields) {
  const errors = [...fields.lineErrors, ...fields.messages];
  if (fields.status != null && fields.status !== '1') errors.push(`TallyPrime returned STATUS=${fields.status}; import was not confirmed.`);
  if (fields.errorCount > 0 && fields.lineErrors.length === 0 && fields.messages.length === 0) {
    errors.push(`TallyPrime reported ERRORS=${fields.errorCount} without a LINEERROR explanation.`);
  }
  if (fields.cancelled > 0) errors.push(`TallyPrime reported CANCELLED=${fields.cancelled}.`);
  if (fields.exceptions > 0) {
    errors.push(`TallyPrime reported EXCEPTIONS=${fields.exceptions}${fields.lineErrors.length ? '.' : ' but returned no LINEERROR explanation.'}`);
  }
  if (fields.created + fields.altered === 0 && errors.length === 0) errors.push('TallyPrime did not report a created or altered voucher.');
  const summary = {
    status: fields.status == null ? null : String(fields.status).slice(0, 40),
    created: fields.created,
    altered: fields.altered,
    errors: fields.errorCount,
    cancelled: fields.cancelled,
    exceptions: fields.exceptions,
    line_errors: fields.lineErrors.slice(0, 200),
    voucher_number: fields.voucherNumber,
  };
  return {
    ok: (fields.status == null || fields.status === '1') && fields.created + fields.altered > 0 && errors.length === 0,
    created: fields.created,
    altered: fields.altered,
    errorCount: fields.errorCount,
    cancelled: fields.cancelled,
    exceptions: fields.exceptions,
    status: fields.status,
    lineErrors: fields.lineErrors,
    errors,
    voucherNumber: fields.voucherNumber,
    summary,
    missingMaster: extractMissingMaster(errors),
  };
}

function parseTallyResponse(body) {
  const text = String(body || '').replace(/^\uFEFF/, '').trim();
  if (!text) return importResult({ status: null, created: 0, altered: 0, errorCount: 0, cancelled: 0, exceptions: 0, lineErrors: [], messages: ['TallyPrime returned an empty response.'], voucherNumber: null });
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
      const asCount = (item) => Math.max(0, Number.parseInt(String(item ?? '0'), 10) || 0);
      const bodyData = value(value(parsed, ['body']), ['data']);
      const data = bodyData ?? value(parsed, ['data']) ?? parsed;
      const statusValue = value(data, ['status']) ?? value(value(parsed, ['header']), ['status']) ?? value(parsed, ['status']);
      const status = statusValue == null || String(statusValue).trim() === '' ? null : String(statusValue).trim();
      const errorValue = value(data, ['errors', 'error']);
      const numericErrorCount = typeof errorValue === 'number' || (typeof errorValue === 'string' && /^\d+$/.test(errorValue.trim()));
      const asErrorList = (items) => (Array.isArray(items) ? items : items == null || items === '' ? [] : [items])
        .map((item) => decodeXmlText(String(item).trim())).filter(Boolean);
      const lineErrors = asErrorList(value(data, ['lineerror', 'lineerrors']) ?? value(parsed, ['lineerror', 'lineerrors']));
      const messages = numericErrorCount ? [] : asErrorList(errorValue);
      const errorCount = numericErrorCount ? asCount(errorValue) : asCount(value(data, ['errorcount', 'error_count']));
      const voucher = value(data, ['lastvchid', 'lastvch_id', 'lastvchno', 'vouchernumber']);
      return importResult({
        status,
        created: asCount(value(data, ['created'])),
        altered: asCount(value(data, ['altered'])),
        errorCount,
        cancelled: asCount(value(data, ['cancelled', 'canceled'])),
        exceptions: asCount(value(data, ['exceptions'])),
        lineErrors,
        messages,
        voucherNumber: normalizedVoucherNumber(voucher),
      });
    } catch {
      return importResult({ status: null, created: 0, altered: 0, errorCount: 0, cancelled: 0, exceptions: 0,
        lineErrors: [], messages: ['TallyPrime returned malformed JSON and did not confirm whether the purchase was added. Check TallyPrime’s Purchase Register before retrying.'], voucherNumber: null });
    }
  }
  const tag = (name) => text.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`, 'i'))?.[1]?.trim() ?? null;
  const lineErrors = extractLineErrors(text);
  const created = Math.max(0, Number.parseInt(tag('CREATED') || '0', 10) || 0);
  const altered = Math.max(0, Number.parseInt(tag('ALTERED') || '0', 10) || 0);
  const errorCount = extractReportedErrorCount(text, lineErrors.length);
  const status = extractImportStatus(text);
  return importResult({
    status,
    created,
    altered,
    errorCount,
    cancelled: Math.max(0, Number.parseInt(tag('CANCELLED') || '0', 10) || 0),
    exceptions: Math.max(0, Number.parseInt(tag('EXCEPTIONS') || '0', 10) || 0),
    lineErrors,
    messages: [],
    voucherNumber: normalizedVoucherNumber(tag('LASTVCHID') || tag('LASTVCH_ID') || tag('LASTVCHNO')),
  });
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
    ...(outcome.summary ? { tally_import_summary: outcome.summary } : {}),
    ...(outcome.responseTruncated ? { tally_response_truncated: true } : {}),
    ...(outcome.diagnostic ? {
      tally_diagnostic: {
        tally_host: outcome.diagnostic.host,
        tally_port: outcome.diagnostic.port,
        connection_status: outcome.diagnostic.connectionStatus,
        request_started_at: outcome.diagnostic.requestStartedAt,
        response_received_at: outcome.diagnostic.responseReceivedAt,
        http_status: outcome.diagnostic.httpStatus,
        request_payload: outcome.diagnostic.requestPayload,
        request_format: job.mode,
        target_company: job.tally_company ?? null,
        bridge_active_company: job.bridge_active_company ?? null,
        bridge_version: job.bridge_version ?? null,
        response_truncated: outcome.diagnostic.responseTruncated,
      },
    } : {}),
    error_message: outcome.ok ? null : (outcome.errors || ['TallyPrime did not confirm the purchase.']).join('; ').slice(0, 2000),
    ...(masterResult ? { master_resolution: { ...masterResult, purchase_id: job.purchase_id, idempotency_key: job.idempotency_key } } : {}),
    ...(outcome.createdMaster ? { master_created: outcome.createdMaster } : {}),
    timestamp: new Date().toISOString(),
  };
}

function newRequestId() {
  return crypto.randomUUID();
}

module.exports = { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, parseTallyResponse, buildStockItemNamesRequest, buildUnitNamesRequest, buildStockGroupNamesRequest, buildStockItemImportRequest, buildLedgerImportRequest, buildLedgerNamesRequest, buildMasterCollectionRequest, extractMasterRows, extractStockItems, extractLedgers, readTallyMasterSet, synchronizeTallyMasters, withStockItemUnit, processApprovedMasterAction, processPurchaseWithStockRecovery, makeResult, newRequestId };
