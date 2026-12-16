const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildStockItemImportRequest,
  buildLedgerImportRequest,
  buildUnitNamesRequest,
  buildStockGroupNamesRequest,
  processApprovedMasterAction,
  processPurchaseWithStockRecovery,
  withStockItemUnit,
  parseTallyResponse,
  makeResult,
} = require('../electron/core.cjs');

const mockResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
const emptyStockList = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
const emptyLedgerList = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
const itemList = (name = 'Dazzy Bolivia Box 5/30pcs 18*1', unit = 'PCS', parent = 'Primary', hsn = '', description = '') =>
  `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="${name}"><NAME>${name}</NAME><BASEUNITS>${unit}</BASEUNITS><PARENT>${parent}</PARENT>${hsn ? `<HSNCODE>${hsn}</HSNCODE>` : ''}${description ? `<DESCRIPTION.LIST><DESCRIPTION>${description}</DESCRIPTION></DESCRIPTION.LIST>` : ''}</STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
const namedList = (tag, names) => `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA>${names.map((name) => `<TALLYMESSAGE><${tag} NAME="${name}"><NAME>${name}</NAME></${tag}></TALLYMESSAGE>`).join('')}</DATA></BODY></ENVELOPE>`;
const unitList = (...names) => namedList('UNIT', names);
const stockGroupList = (...names) => namedList('STOCKGROUP', names);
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
    payload: '<ENVELOPE><VOUCHER REMOTEID="company:purchase-501"><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Dazzy Bolivia Box 5/30pcs 18*1</STOCKITEMNAME><RATE>10/pcs</RATE><ACTUALQTY>1 pcs</ACTUALQTY><BILLEDQTY>1 pcs</BILLEDQTY><AMOUNT>-10.00</AMOUNT></ALLINVENTORYENTRIES.LIST></VOUCHER></ENVELOPE>',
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

test('approved Stock Item XML maps the confirmed name, verified default group, unit, HSN, description and GST data', () => {
  const xml = buildStockItemImportRequest({
    master_name: 'Dazzy & Bolivia', parent_group: 'Primary', unit: 'PCS', hsn_code: '1234', description: 'Tea & snacks', gst_rate: 18,
    applicable_from: '2026-04-01',
  }, 'THAMARAI STORE');
  assert.match(xml, /<STOCKITEM Action="Create">/);
  assert.match(xml, /<NAME>Dazzy &amp; Bolivia<\/NAME>/);
  assert.match(xml, /<PARENT>Primary<\/PARENT>/);
  assert.match(xml, /<BASEUNITS>PCS<\/BASEUNITS>/);
  assert.match(xml, /<HSNCODE>1234<\/HSNCODE>/);
  assert.match(xml, /<DESCRIPTION\.LIST><DESCRIPTION>Tea &amp; snacks<\/DESCRIPTION><\/DESCRIPTION\.LIST>/);
  assert.match(xml, /<GSTRATEDUTYHEAD>Central Tax<\/GSTRATEDUTYHEAD>/);
  assert.match(xml, /<GSTRATE>9<\/GSTRATE>/);
  assert.match(xml, /<GSTRATE>18<\/GSTRATE>/);
  assert.match(xml, /<SVCURRENTCOMPANY>THAMARAI STORE<\/SVCURRENTCOMPANY>/);
  assert.doesNotMatch(xml, /<OPENING(?:BALANCE|RATE|VALUE)>|<GODOWN>/);
});

test('unit and default-group lookups include the selected Tally company', () => {
  assert.match(buildUnitNamesRequest('Sample & Traders'), /<SVCURRENTCOMPANY>Sample &amp; Traders<\/SVCURRENTCOMPANY>/);
  assert.match(buildUnitNamesRequest('Sample Traders'), /<TYPE>Unit<\/TYPE>/);
  assert.match(buildStockGroupNamesRequest('Sample Traders'), /<TYPE>Stock Group<\/TYPE>/);
  assert.match(buildStockGroupNamesRequest('Sample Traders'), /<SVCURRENTCOMPANY>Sample Traders<\/SVCURRENTCOMPANY>/);
});

test('optional HSN and description can both be omitted', () => {
  const xml = buildStockItemImportRequest({ master_name: 'Sample Item', parent_group: 'Primary', unit: 'PCS' }, 'Sample Traders');
  assert.doesNotMatch(xml, /<HSNDETAILS\.LIST>|<DESCRIPTION\.LIST>/);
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
    master_name: 'Sample Item', parent_group: 'Primary', unit: 'PCS', gst_rate: 18, taxability: 'Exempt',
  }, 'Sample Traders'), /Only Taxable items can have a non-zero GST rate/);
});

test('approved zero-rate Non-GST Stock Items are sent with the user-selected taxability', () => {
  const xml = buildStockItemImportRequest({
    master_name: 'Sample Item', parent_group: 'Primary', unit: 'PCS', gst_rate: 0, taxability: 'Non-GST', applicable_from: '2026-04-01',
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
  assert.deepEqual(outcome.masterResolution.suggestions[0], { name: 'Dazzy Bolivia Box 5/30pcs 18*1 Plus', unit: 'PCS', parent_group: 'Primary' });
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

test('review-time Stock Item approval verifies the master without posting the purchase voucher', async () => {
  const requests = [];
  const responses = [
    mockResponse(200, emptyStockList),
    mockResponse(200, unitList('PCS')),
    mockResponse(200, stockGroupList('Primary')),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemList('New Tea 500 GM', 'PCS', 'Primary', '0902', 'Tea powder')),
  ];
  const result = await processApprovedMasterAction(
    { port: 9000, tally_company: 'Sample Traders' },
    { master_type: 'STOCK_ITEM', master_name: 'New Tea 500 GM', parent_group: 'Primary', unit: 'PCS', hsn_code: '0902', description: 'Tea powder' },
    async (url, init) => { requests.push({ url, init }); return responses.shift(); },
  );
  assert.equal(result.ok, true);
  assert.equal(result.master.master_name, 'New Tea 500 GM');
  assert.equal(requests.some((request) => request.init.body.includes('<VOUCHER')), false);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 1);
});

test('review-time supplier approval verifies the Tally Ledger without posting the purchase voucher', async () => {
  const requests = [];
  const responses = [
    mockResponse(200, emptyLedgerList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, ledgerList('New Supplier', 'Sundry Creditors', '33AAABC1234D1Z5')),
  ];
  const result = await processApprovedMasterAction(
    { port: 9000, tally_company: 'Sample Traders' },
    { master_type: 'LEDGER', master_name: 'New Supplier', parent_group: 'Sundry Creditors', gstin: '33AAABC1234D1Z5' },
    async (url, init) => { requests.push({ url, init }); return responses.shift(); },
  );
  assert.equal(result.ok, true);
  assert.equal(result.master.parent_group, 'Sundry Creditors');
  assert.equal(requests.some((request) => request.init.body.includes('<VOUCHER')), false);
  assert.equal(requests.filter((request) => request.init.body.includes('<LEDGER Action="Create">')).length, 1);
});

test('normalized existing Stock Item is reused instead of creating a duplicate', async () => {
  const requests = [];
  const result = await processApprovedMasterAction(
    { port: 9000, tally_company: 'Sample Traders' },
    { master_type: 'STOCK_ITEM', master_name: 'Tea—Powder 500 GM', parent_group: 'Primary', unit: 'PCS' },
    async (url, init) => { requests.push({ url, init }); return mockResponse(200, itemList('Tea Powder 500 GM', 'PCS', 'Primary')); },
  );
  assert.equal(result.ok, true);
  assert.equal(result.master.master_name, 'Tea Powder 500 GM');
  assert.equal(requests.some((request) => request.init.body.includes('<STOCKITEM Action="Create">')), false);
});

test('a matching supplier GSTIN under another Tally Ledger name blocks duplicate creation', async () => {
  const requests = [];
  const result = await processApprovedMasterAction(
    { port: 9000, tally_company: 'Sample Traders' },
    { master_type: 'LEDGER', master_name: 'Supplier Copy', parent_group: 'Sundry Creditors', gstin: '33AAABC1234D1Z5' },
    async (url, init) => { requests.push({ url, init }); return mockResponse(200, ledgerList('Supplier Original', 'Sundry Creditors', '33AAABC1234D1Z5')); },
  );
  assert.equal(result.ok, false);
  assert.match(result.error_message, /already exists as "Supplier Original"/);
  assert.equal(requests.some((request) => request.init.body.includes('<LEDGER Action="Create">')), false);
});

test('a user-approved Stock Item is created, verified, then the original voucher is resumed with the same identity', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'pcs', hsn_code: '1234', description: 'Test item description', gst_rate: 18 } });
  const { outcome, requests, events } = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, unitList('PCS')),
    mockResponse(200, stockGroupList('Primary')),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemList(undefined, 'PCS', 'Primary', '1234', 'Test item description')),
    mockResponse(200, successfulVoucherResponse('PV-502')),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.voucherNumber, 'PV-502');
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 1);
  assert.match(requests.at(-1).init.body, /<RATE>10\/PCS<\/RATE>/);
  assert.match(requests.at(-1).init.body, /<BILLEDQTY>1 PCS<\/BILLEDQTY>/);
  assert.match(requests.at(-1).init.body, /<VOUCHER REMOTEID="company:purchase-501">/);
  assert.match(requests.find((request) => request.init.body.includes('<STOCKITEM Action="Create">')).init.body, /<DESCRIPTION\.LIST><DESCRIPTION>Test item description<\/DESCRIPTION><\/DESCRIPTION\.LIST>/);
  assert.match(requests.find((request) => request.init.body.includes('PurchaseFlow Unit Names')).init.body, /<SVCURRENTCOMPANY>Sample Traders<\/SVCURRENTCOMPANY>/);
  assert.match(requests.find((request) => request.init.body.includes('PurchaseFlow Stock Group Names')).init.body, /<SVCURRENTCOMPANY>Sample Traders<\/SVCURRENTCOMPANY>/);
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

test('an already matching approved Ledger keeps the existing no-duplicate result flow', async () => {
  const job = makeJob({ master_action: { master_type: 'LEDGER', master_name: 'THAMARAI STORE', parent_group: 'Sundry Creditors', gstin: '29AABCK1234F1Z5' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, ledgerList('THAMARAI STORE', 'Sundry Creditors', '29AABCK1234F1Z5')),
    mockResponse(200, successfulVoucherResponse('PV-LEDGER-EXISTING')),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.createdMaster, undefined);
  assert.equal(requests.some((request) => request.init.body.includes('<LEDGER Action="Create">')), false);
  assert.equal(requests.at(-1).init.body, job.payload);
});

test('resuming a user-approved create after an interruption reuses an exact master without duplication', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'PCS' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, itemList()),
    mockResponse(200, successfulVoucherResponse()),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER REMOTEID="company:purchase-501">')).length, 1);
  assert.equal(outcome.createdMaster.master_type, 'STOCK_ITEM');
});

test('an uncertain Stock Item creation is checked in Tally before retry and never duplicates the voucher', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'PCS' } });
  const first = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, unitList('PCS')),
    mockResponse(200, stockGroupList('Primary')),
    new Error('TallyPrime request timed out'),
  ]);
  assert.equal(first.outcome.masterResolution.status, 'CREATE_FAILED');
  assert.equal(first.requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 1);
  assert.equal(first.requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 0);

  const retry = await runWithResponses(job, [
    mockResponse(200, itemList()),
    mockResponse(200, successfulVoucherResponse('PV-504')),
  ]);
  assert.equal(retry.outcome.ok, true);
  assert.equal(retry.requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(retry.requests.filter((request) => request.init.body.includes('<VOUCHER REMOTEID="company:purchase-501">')).length, 1);
  assert.equal(makeResult(job, retry.outcome).idempotency_key, 'company:purchase-501');
});

test('a unit missing from TallyPrime stays a structured failure and never creates a unit, group, item or voucher', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'Pcs' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, unitList('BOX')),
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.masterResolution.status, 'CREATE_FAILED');
  assert.equal(outcome.masterResolution.message, "Unit 'Pcs' does not exist in TallyPrime. Please create this unit in TallyPrime first and try again.");
  assert.equal(requests.length, 2);
  assert.equal(requests.some((request) => request.init.body.includes('<UNIT Action="Create">')), false);
  assert.equal(requests.some((request) => request.init.body.includes('<STOCKGROUP Action="Create">')), false);
  assert.equal(requests.some((request) => request.init.body.includes('<STOCKITEM Action="Create">')), false);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 0);
  assert.equal(makeResult(job, outcome).result, 'MASTER_CREATE_FAILED');
});

test('a missing verified Primary Stock Group is reported and no arbitrary group is used', async () => {
  const job = makeJob({ master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'PCS' } });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, emptyStockList),
    mockResponse(200, unitList('PCS')),
    mockResponse(200, stockGroupList('General Stock')),
  ]);
  assert.equal(outcome.masterResolution.status, 'CREATE_FAILED');
  assert.match(outcome.masterResolution.message, /default Stock Group "Primary" is not available/i);
  assert.equal(requests.length, 3);
  assert.equal(requests.some((request) => request.init.body.includes('<STOCKITEM Action="Create">')), false);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 0);
});

test('Stock Item creation requires the configured Tally company', async () => {
  const job = makeJob({ tally_company: null, master_action: { master_type: 'STOCK_ITEM', master_name: 'Dazzy Bolivia Box 5/30pcs 18*1', parent_group: 'Primary', unit: 'PCS' } });
  const { outcome, requests } = await runWithResponses(job, []);
  assert.equal(outcome.masterResolution.status, 'CREATE_FAILED');
  assert.match(outcome.masterResolution.message, /Tally company is not configured/i);
  assert.equal(requests.length, 0);
});

test('approved units are canonicalized in XML and JSON voucher lines without changing quantity or amount', () => {
  const xml = withStockItemUnit(makeJob().payload, 'XML', 'Dazzy Bolivia Box 5/30pcs 18*1', 'PCS');
  assert.match(xml, /<ACTUALQTY>1 PCS<\/ACTUALQTY>/);
  assert.match(xml, /<BILLEDQTY>1 PCS<\/BILLEDQTY>/);
  assert.match(xml, /<AMOUNT>-10\.00<\/AMOUNT>/);
  const json = withStockItemUnit(JSON.stringify({ allinventoryentries: [{ stockitemname: 'Item A', billedqty: '3 pcs', actualqty: '3 pcs', rate: '12/pcs', amount: -36 }] }), 'JSON', 'Item A', 'Pcs');
  assert.deepEqual(JSON.parse(json).allinventoryentries[0], { stockitemname: 'Item A', billedqty: '3 Pcs', actualqty: '3 Pcs', rate: '12/Pcs', amount: -36 });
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