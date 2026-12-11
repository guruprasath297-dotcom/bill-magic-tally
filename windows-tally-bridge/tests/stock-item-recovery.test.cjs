const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildStockItemImportRequest,
  buildLedgerImportRequest,
  processPurchaseWithStockRecovery,
  parseTallyResponse,
  makeResult,
} = require('../electron/core.cjs');

const mockResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
const emptyStockList = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
const emptyLedgerList = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
const itemList = (name = 'Dazzy Bolivia Box 5/30pcs 18*1', unit = 'PCS', parent = 'General Stock') =>
  `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="${name}"><NAME>${name}</NAME><BASEUNITS>${unit}</BASEUNITS><PARENT>${parent}</PARENT></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
const ledgerList = (name = 'THAMARAI STORE', parent = 'Sundry Creditors', gstin = '') =>
  `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><LEDGER NAME="${name}"><NAME>${name}</NAME><PARENT>${parent}</PARENT><PARTYGSTIN>${gstin}</PARTYGSTIN></LEDGER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
const missingItemResponse = (name = 'Dazzy Bolivia Box 5/30pcs 18*1', created = 0) =>
  `<RESPONSE><CREATED>${created}</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Stock Item '${name}' does not exist!</LINEERROR></RESPONSE>`;
const missingLedgerResponse = (name = 'THAMARAI STORE') =>
  `<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Ledger '${name}' does not exist!</LINEERROR></RESPONSE>`;
const createdMasterResponse = '<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>';
const successfulVoucherResponse = (number = 'PV-501') =>
  `<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><LASTVCHID>${number}</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>`;

function makeJob(overrides = {}) {
  return {
    purchase_id: 'purchase-501',
    idempotency_key: 'company:purchase-501',
    attempt_number: 1,
    mode: 'XML',
    port: 9000,
    tally_company: 'Sample Traders',
    supplier_ledger_name: 'THAMARAI STORE',
    payload: '<ENVELOPE><VOUCHER REMOTEID="company:purchase-501"><STOCKITEMNAME>Dazzy Bolivia Box 5/30pcs 18*1</STOCKITEMNAME></VOUCHER></ENVELOPE>',
    stock_items: [{ stock_item_name: 'Dazzy Bolivia Box 5/30pcs 18*1', unit: 'PCS' }],
    ...overrides,
  };
}

async function runWithResponses(job, responses) {
  const requests = [];
  const events = [];
  const fetchMock = async (url, init) => {
    requests.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected Tally request.');
    if (response instanceof Error) throw response;
    return response;
  };
  const outcome = await processPurchaseWithStockRecovery(job, fetchMock, (message) => events.push(message));
  return { outcome, requests, events };
}

test('approved Stock Item XML uses the confirmed name, group, unit and optional GST data', () => {
  const xml = buildStockItemImportRequest({
    master_name: 'Dazzy & Bolivia', parent_group: 'General Stock', unit: 'PCS', hsn_code: '1234', gst_rate: 18,
    applicable_from: '2026-04-01',
  }, 'THAMARAI STORE');
  assert.match(xml, /<STOCKITEM Action="Create">/);
  assert.match(xml, /<NAME>Dazzy &amp; Bolivia<\/NAME>/);
  assert.match(xml, /<PARENT>General Stock<\/PARENT>/);
  assert.match(xml, /<BASEUNITS>PCS<\/BASEUNITS>/);
  assert.match(xml, /<HSNCODE>1234<\/HSNCODE>/);
  assert.match(xml, /<GSTRATEDUTYHEAD>Central Tax<\/GSTRATEDUTYHEAD>/);
  assert.match(xml, /<GSTRATE>9<\/GSTRATE>/);
  assert.match(xml, /<GSTRATE>18<\/GSTRATE>/);
  assert.match(xml, /<SVCURRENTCOMPANY>THAMARAI STORE<\/SVCURRENTCOMPANY>/);
  assert.doesNotMatch(xml, /<OPENING(?:BALANCE|RATE|VALUE)>|<GODOWN>/);
});

test('approved Ledger XML uses the user-confirmed group and supplier tax details', () => {
  const xml = buildLedgerImportRequest({
    master_name: 'THAMARAI STORE', parent_group: 'Sundry Creditors', gstin: '29AABCK1234F1Z5', state: 'Karnataka',
  }, 'Sample Traders');
  assert.match(xml, /<LEDGER Action="Create">/);
  assert.match(xml, /<NAME>THAMARAI STORE<\/NAME>/);
  assert.match(xml, /<PARENT>Sundry Creditors<\/PARENT>/);
  assert.match(xml, /<PARTYGSTIN>29AABCK1234F1Z5<\/PARTYGSTIN>/);
  assert.match(xml, /<LEDSTATENAME>Karnataka<\/LEDSTATENAME>/);
});

test('approved Stock Item XML rejects a non-taxable selection with a non-zero GST rate', () => {
  assert.throws(() => buildStockItemImportRequest({
    master_name: 'Sample Item', parent_group: 'General Stock', unit: 'PCS', gst_rate: 18, taxability: 'Exempt',
  }, 'Sample Traders'), /Only Taxable items can have a non-zero GST rate/);
});

test('approved zero-rate Non-GST Stock Items are sent with the user-selected taxability', () => {
  const xml = buildStockItemImportRequest({
    master_name: 'Sample Item', parent_group: 'General Stock', unit: 'PCS', gst_rate: 0, taxability: 'Non-GST', applicable_from: '2026-04-01',
  }, 'Sample Traders');
  assert.match(xml, /<GSTAPPLICABLE>Not Applicable<\/GSTAPPLICABLE>/);
  assert.match(xml, /<TAXABILITY>Non-GST<\/TAXABILITY>/);
  assert.match(xml, /<GSTRATE>0<\/GSTRATE>/);
});

test('a missing Stock Item returns a structured pending result and is never auto-created', async () => {
  const { outcome, requests, events } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, itemList('Dazzy Bolivia Box 5/30pcs 18*1 Plus')),
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution.master_type, 'STOCK_ITEM');
  assert.equal(outcome.masterResolution.status, 'NOT_FOUND');
  assert.equal(outcome.masterResolution.requested_name, 'Dazzy Bolivia Box 5/30pcs 18*1');
  assert.deepEqual(outcome.masterResolution.suggestions[0], { name: 'Dazzy Bolivia Box 5/30pcs 18*1 Plus', unit: 'PCS', parent_group: 'General Stock' });
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
  assert.ok(events.some((event) => event.includes('waiting for Stock Item resolution')));
  const result = makeResult(makeJob(), outcome);
  assert.equal(result.result, 'MASTER_NOT_FOUND');
  assert.equal(result.master_resolution.purchase_id, 'purchase-501');
  assert.equal(result.master_resolution.idempotency_key, 'company:purchase-501');
});

test('a missing Ledger returns a structured pending result and candidate names', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingLedgerResponse()),
    mockResponse(200, ledgerList('THAMARAI STORE - MAIN')),
  ]);
  assert.equal(outcome.masterResolution.master_type, 'LEDGER');
  assert.equal(outcome.masterResolution.status, 'NOT_FOUND');
  assert.equal(outcome.masterResolution.requested_name, 'THAMARAI STORE');
  assert.deepEqual(outcome.masterResolution.suggestions, [{ name: 'THAMARAI STORE - MAIN', parent_group: 'Sundry Creditors' }]);
  assert.equal(requests.filter((request) => request.init.body.includes('<LEDGER Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
});

test('existing purchase with no missing masters keeps the current one-request flow', async () => {
  const job = makeJob();
  const { outcome, requests } = await runWithResponses(job, [mockResponse(200, successfulVoucherResponse())]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.body, job.payload);
});

test('a user-approved Stock Item is created, verified, then the original voucher is sent once', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'General Stock', unit: 'PCS', gst_rate: 18 } });
  const { outcome, requests, events } = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemList()),
    mockResponse(200, successfulVoucherResponse('PV-502')),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.voucherNumber, 'PV-502');
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 1);
  assert.equal(requests.filter((request) => request.init.body === job.payload).length, 1);
  assert.equal(outcome.createdMaster.master_type, 'STOCK_ITEM');
  assert.ok(events.some((event) => event.includes('user-approved Stock Item')));
});

test('a user-approved Ledger is created, verified, then the purchase continues', async () => {
  const job = makeJob({ master_action: { master_type: 'LEDGER', master_name: 'THAMARAI STORE', parent_group: 'Sundry Creditors', gstin: '29AABCK1234F1Z5' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, emptyLedgerList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, ledgerList('THAMARAI STORE', 'Sundry Creditors', '29AABCK1234F1Z5')),
    mockResponse(200, successfulVoucherResponse('PV-LEDGER')),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.filter((request) => request.init.body.includes('<LEDGER Action="Create">')).length, 1);
  assert.equal(requests.filter((request) => request.init.body === job.payload).length, 1);
  assert.equal(outcome.createdMaster.master_type, 'LEDGER');
});

test('resuming a user-approved create after an interruption reuses an exact master without duplication', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'General Stock', unit: 'PCS' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, itemList()),
    mockResponse(200, successfulVoucherResponse()),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body === job.payload).length, 1);
  assert.equal(outcome.createdMaster, undefined);
});

test('approved master creation failure stays a structured resolution and does not send the purchase', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'General Stock', unit: 'PCS' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Unit "PCS" does not exist</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution.status, 'CREATE_FAILED');
  assert.match(outcome.masterResolution.message, /Unit "PCS" does not exist/);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 0);
  assert.equal(makeResult(job, outcome).result, 'MASTER_CREATE_FAILED');
});

test('an approved master must have the user-confirmed group and unit before any Tally request', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: '', unit: '' } });
  const { outcome, requests } = await runWithResponses(job, []);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution.status, 'CREATE_FAILED');
  assert.equal(requests.length, 0);
});

test('a confirmed missing-master error with any created voucher is not returned for resolution', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [mockResponse(200, missingItemResponse(undefined, 1))]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution, undefined);
  assert.match(outcome.errors.join(' '), /not retried.*created or altered voucher/i);
  assert.equal(requests.length, 1);
});

test('an unnamed missing Stock Item with multiple purchase lines is not guessed', async () => {
  const job = makeJob({ stock_items: [
    { stock_item_name: 'Item One', unit: 'PCS' },
    { stock_item_name: 'Item Two', unit: 'BOX' },
  ] });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Stock Item does not exist!</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.masterResolution, undefined);
  assert.match(outcome.errors.join(' '), /did not identify which purchase line/);
  assert.equal(requests.length, 1);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
});

test('a normal Tally error stays failed and does not trigger any master creation', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Company is not selected</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution, undefined);
  assert.match(outcome.errors.join(' '), /Company is not selected/);
  assert.equal(requests.length, 1);
});

test('XML and JSON error responses identify both missing master kinds without becoming success', () => {
  const stock = parseTallyResponse("<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Stock Item 'A &amp; B' does not exist!</LINEERROR></RESPONSE>");
  const ledger = parseTallyResponse(JSON.stringify({ created: 0, errors: ["Ledger 'Supplier One' does not exist!"] }));
  assert.equal(stock.ok, false);
  assert.deepEqual(stock.missingMaster, { master_type: 'STOCK_ITEM', requested_name: 'A & B' });
  assert.equal(ledger.ok, false);
  assert.deepEqual(ledger.missingMaster, { master_type: 'LEDGER', requested_name: 'Supplier One' });
});

test('JSON purchase mode preserves the payload and does not auto-create a missing Stock Item', async () => {
  const payload = JSON.stringify({ metadata: { remoteid: 'company:purchase-501' }, stockitemname: 'Dazzy Bolivia Box 5/30pcs 18*1' });
  const job = makeJob({ mode: 'JSON', payload });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, JSON.stringify({ errors: ["Stock Item 'Dazzy Bolivia Box 5/30pcs 18*1' does not exist!"], created: 0 })),
    mockResponse(200, itemList()),
  ]);
  assert.equal(outcome.masterResolution.status, 'NOT_FOUND');
  assert.equal(requests[0].init.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(requests[0].init.body, payload);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
});