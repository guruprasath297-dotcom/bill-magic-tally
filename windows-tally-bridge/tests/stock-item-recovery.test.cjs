const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStockItemImportRequest, processPurchaseWithStockRecovery, parseTallyResponse } = require('../electron/core.cjs');

const mockResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
const emptyStockList = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
const itemStockList = (name = 'Dazzy Bolivia Box 5/30pcs 18*1', unit = 'PCS') =>
  `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="${name}"><NAME>${name}</NAME><BASEUNITS>${unit}</BASEUNITS></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
const missingItemResponse = (name = 'Dazzy Bolivia Box 5/30pcs 18*1', created = 0) =>
  `<RESPONSE><CREATED>${created}</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Stock Item '${name}' does not exist!</LINEERROR></RESPONSE>`;
const createdMasterResponse = '<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>';
const successfulVoucherResponse = (number = 'PV-501') =>
  `<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><LASTVCHID>${number}</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>`;

function makeJob(overrides = {}) {
  return {
    purchase_id: 'purchase-501',
    idempotency_key: 'company:purchase-501',
    mode: 'XML',
    port: 9000,
    tally_company: 'Sample Traders',
    payload: '<ENVELOPE><VOUCHER REMOTEID="company:purchase-501"><STOCKITEMNAME>Dazzy Bolivia Box 5/30pcs 18*1</STOCKITEMNAME></VOUCHER></ENVELOPE>',
    stock_items: [{ stock_item_name: 'Dazzy Bolivia Box 5/30pcs 18*1', unit: 'PCS' }],
    ...overrides,
  };
}

function runWithResponses(job, responses) {
  const requests = [];
  const events = [];
  const fetchMock = async (url, init) => {
    requests.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected Tally request.');
    if (response instanceof Error) throw response;
    return response;
  };
  return processPurchaseWithStockRecovery(job, fetchMock, (message) => events.push(message))
    .then((outcome) => ({ outcome, requests, events }));
}

function recoveryResponses({ name, unit, voucherNumber = 'PV-501' } = {}) {
  return [
    mockResponse(200, missingItemResponse(name)),
    mockResponse(200, emptyStockList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemStockList(name, unit)),
    mockResponse(200, successfulVoucherResponse(voucherNumber)),
  ];
}

test('builds the documented All Masters Stock Item import request for the selected company', () => {
  const xml = buildStockItemImportRequest(
    { name: 'Dazzy Bolivia Box 5/30pcs 18*1', unit: 'PCS' },
    'THAMARAI STORE - 2026 - 2027',
  );
  assert.match(xml, /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/);
  assert.match(xml, /<TYPE>Data<\/TYPE><ID>All Masters<\/ID>/);
  assert.match(xml, /<IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters<\/REPORTNAME>/);
  assert.match(xml, /<REQUESTDATA><TALLYMESSAGE[^>]*><STOCKITEM Action="Create">/);
  assert.match(xml, /<SVCURRENTCOMPANY>THAMARAI STORE - 2026 - 2027<\/SVCURRENTCOMPANY>/);
  assert.match(xml, /<NAME>Dazzy Bolivia Box 5\/30pcs 18\*1<\/NAME>/);
  assert.match(xml, /<BASEUNITS>PCS<\/BASEUNITS>/);
  assert.doesNotMatch(xml, /<PARENT>|<OPENING(?:BALANCE|RATE|VALUE)>|<GODOWN>|GSTDETAILS/);
});

test('XML-escapes the item name, unit, and company in the Stock Item request', () => {
  const xml = buildStockItemImportRequest(
    { name: `A & <B> "C" 'D'`, unit: 'P&<CS>' },
    `THAMARAI & STORE`,
  );
  assert.match(xml, /<NAME>A &amp; &lt;B&gt; &quot;C&quot; &apos;D&apos;<\/NAME>/);
  assert.match(xml, /<BASEUNITS>P&amp;&lt;CS&gt;<\/BASEUNITS>/);
  assert.match(xml, /<SVCURRENTCOMPANY>THAMARAI &amp; STORE<\/SVCURRENTCOMPANY>/);
});

test('existing Stock Item purchases succeed without a lookup or create', async () => {
  const job = makeJob();
  const { outcome, requests } = await runWithResponses(job, [mockResponse(200, successfulVoucherResponse())]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.body, job.payload);
});

test('missing Stock Item is queried, created with only the supplied name and unit, then verified', async () => {
  const { outcome, requests, events } = await runWithResponses(makeJob(), recoveryResponses());
  const createRequest = requests[2].init.body;
  assert.equal(outcome.ok, true);
  assert.match(requests[1].init.body, /<TYPE>Collection<\/TYPE>/);
  assert.match(requests[1].init.body, /<TYPE>Stock Item<\/TYPE>/);
  assert.match(createRequest, /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/);
  assert.match(createRequest, /<STOCKITEM Action="Create">/);
  assert.match(createRequest, /<NAME>Dazzy Bolivia Box 5\/30pcs 18\*1<\/NAME>/);
  assert.match(createRequest, /<BASEUNITS>PCS<\/BASEUNITS>/);
  assert.match(createRequest, /<SVCURRENTCOMPANY>Sample Traders<\/SVCURRENTCOMPANY>/);
  assert.doesNotMatch(createRequest, /<PARENT>|<OPENING(?:BALANCE|RATE|VALUE)>|<GODOWN>|GSTDETAILS/);
  assert.ok(events.includes('Stock Item not found: Dazzy Bolivia Box 5/30pcs 18*1'));
  assert.ok(events.includes('Creating Stock Item in TallyPrime: Dazzy Bolivia Box 5/30pcs 18*1'));
  assert.ok(events.some((event) => event.includes('Stock Item creation response: HTTP=200, STATUS=not reported, CREATED=1, ALTERED=0, ERRORS=0')));
  assert.ok(events.includes('Stock Item created successfully.'));
});

test('missing Stock Item retry sends the original purchase payload exactly once', async () => {
  const job = makeJob();
  const { requests } = await runWithResponses(job, recoveryResponses());
  const purchaseRequests = requests.filter((request) => request.init.body === job.payload);
  assert.equal(purchaseRequests.length, 2);
  assert.equal(purchaseRequests[0].init.body, purchaseRequests[1].init.body);
  assert.match(purchaseRequests[0].init.body, /REMOTEID="company:purchase-501"/);
});

test('successful retry returns the voucher number from the retry response', async () => {
  const { outcome } = await runWithResponses(makeJob(), recoveryResponses({ voucherNumber: 'PV-502' }));
  assert.equal(outcome.ok, true);
  assert.equal(outcome.voucherNumber, 'PV-502');
});

test('Stock Item creation failure returns Tally’s actual error and does not retry the purchase', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Unit "PCS" does not exist</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /Unit "PCS" does not exist/);
  assert.equal(requests.length, 3);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
});

test('HTTP 200 with a Stock Item import error logs actual counts and stops before verification or retry', async () => {
  const { outcome, requests, events } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><LINEERROR>Unit "PCS" does not exist</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /Unit "PCS" does not exist/);
  assert.ok(events.some((event) => event.includes('Stock Item creation response: HTTP=200') && event.includes('CREATED=0') && event.includes('ERRORS=1') && event.includes('Unit "PCS" does not exist')));
  assert.equal(requests.length, 3);
});

test('HTTP 200 without created or altered counts is not treated as Stock Item success', async () => {
  const { outcome, requests, events } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>'),
    mockResponse(200, itemStockList()),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /did not confirm that the Stock Item was created/i);
  assert.equal(requests.length, 3);
  assert.equal(events.includes('Stock Item created successfully.'), false);
});

test('a confirmed Stock Item import must be verified before the purchase is retried', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, emptyStockList),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /not found in Tally after the import/i);
  assert.equal(requests.length, 4);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
});

test('a rejected Stock Item import status is a failure even if counts claim creation', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></BODY></ENVELOPE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /reported import status 0/i);
  assert.equal(requests.length, 3);
});

test('failed purchase retry returns its actual error and is not retried again', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, emptyStockList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemStockList()),
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Company is not selected</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /Company is not selected/);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 2);
});

test('an exact existing item is reused and never created a second time', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, itemStockList()),
    mockResponse(200, successfulVoucherResponse('PV-503')),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 2);
});

test('a case or spacing near-match is not duplicated or silently substituted', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, itemStockList('dazzy  bolivia box 5/30pcs 18*1', 'PCS')),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /similarly named Stock Item/);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
});

test('an exact name with a different unit is not created or retried', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, missingItemResponse()),
    mockResponse(200, itemStockList('Dazzy Bolivia Box 5/30pcs 18*1', 'BOX')),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /with unit "BOX", not the supplied unit "PCS"/);
  assert.equal(requests.filter((request) => request.init.body.includes('<STOCKITEM Action="Create">')).length, 0);
  assert.equal(requests.filter((request) => request.init.body.includes('<VOUCHER')).length, 1);
});

test('a possible first voucher creation prevents any automatic retry', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [mockResponse(200, missingItemResponse(undefined, 1))]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /not retried.*created or altered voucher/i);
  assert.equal(requests.length, 1);
});

test('non-stock-item Tally errors never trigger Stock Item creation', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Company is not selected</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /Company is not selected/);
  assert.equal(requests.length, 1);
});

test('HTTP 200 with a Tally XML import error remains a failed purchase', async () => {
  const { outcome, requests } = await runWithResponses(makeJob(), [
    mockResponse(200, '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Unknown party ledger</LINEERROR></RESPONSE>'),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /Unknown party ledger/);
  assert.match(outcome.response, /<LINEERROR>Unknown party ledger<\/LINEERROR>/);
  assert.equal(requests.length, 1);
});

test('JSON purchase mode keeps its original payload while using XML only for master recovery', async () => {
  const payload = JSON.stringify({ metadata: { remoteid: 'company:purchase-501' }, stockitemname: 'Dazzy Bolivia Box 5/30pcs 18*1' });
  const job = makeJob({ mode: 'JSON', payload });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, JSON.stringify({ errors: ["Stock Item 'Dazzy Bolivia Box 5/30pcs 18*1' does not exist!"], created: 0 })),
    mockResponse(200, emptyStockList),
    mockResponse(200, createdMasterResponse),
    mockResponse(200, itemStockList()),
    mockResponse(200, JSON.stringify({ created: 1, altered: 0, lastvchid: 'PV-JSON', errors: 0 })),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.voucherNumber, 'PV-JSON');
  assert.equal(requests[0].init.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(requests[0].init.body, payload);
  assert.equal(requests[2].init.headers['content-type'], 'text/xml; charset=utf-8');
  assert.equal(requests[4].init.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(requests[4].init.body, payload);
});

test('JSONEx purchase mode keeps the existing request and response path', async () => {
  const payload = JSON.stringify({ header: { tallyrequest: 'Import', type: 'Data' }, body: { data: { tallymessage: [] } } });
  const job = makeJob({ mode: 'JSONEX', payload });
  const { outcome, requests } = await runWithResponses(job, [
    mockResponse(200, JSON.stringify({ created: 1, altered: 0, lastvchid: 'PV-JSONEX', errors: 0 })),
  ]);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.voucherNumber, 'PV-JSONEX');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(requests[0].init.body, payload);
});

test('missing unit stops before item creation', async () => {
  const { outcome, requests } = await runWithResponses(makeJob({ stock_items: [{ stock_item_name: 'Dazzy Bolivia Box 5/30pcs 18*1', unit: null }] }), [
    mockResponse(200, missingItemResponse()),
  ]);
  assert.equal(outcome.ok, false);
  assert.match(outcome.errors.join(' '), /did not supply a unit/);
  assert.equal(requests.length, 1);
});

test('two simultaneous purchases do not create the same Stock Item twice', async () => {
  const jobOne = makeJob();
  const jobTwo = makeJob({ purchase_id: 'purchase-502', idempotency_key: 'company:purchase-502', payload: '<ENVELOPE><VOUCHER REMOTEID="company:purchase-502"><STOCKITEMNAME>Dazzy Bolivia Box 5/30pcs 18*1</STOCKITEMNAME></VOUCHER></ENVELOPE>' });
  const purchaseCounts = new Map();
  const requests = [];
  let stockItemExists = false;
  let createCount = 0;
  const fetchMock = async (url, init) => {
    requests.push({ url, init });
    if (init.body === jobOne.payload || init.body === jobTwo.payload) {
      const count = (purchaseCounts.get(init.body) ?? 0) + 1;
      purchaseCounts.set(init.body, count);
      return count === 1 ? mockResponse(200, missingItemResponse()) : mockResponse(200, successfulVoucherResponse());
    }
    if (init.body.includes('<ID>PurchaseFlow Stock Item Names</ID>')) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return mockResponse(200, stockItemExists ? itemStockList() : emptyStockList);
    }
    if (init.body.includes('<STOCKITEM Action="Create">')) {
      createCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      stockItemExists = true;
      return mockResponse(200, createdMasterResponse);
    }
    throw new Error('Unexpected Tally request.');
  };
  const [one, two] = await Promise.all([
    processPurchaseWithStockRecovery(jobOne, fetchMock),
    processPurchaseWithStockRecovery(jobTwo, fetchMock),
  ]);
  assert.equal(one.ok, true);
  assert.equal(two.ok, true);
  assert.equal(createCount, 1);
});

test('response parser extracts a missing Stock Item name without promoting its error to success', () => {
  const parsed = parseTallyResponse("<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Stock Item 'A &amp; B' does not exist!</LINEERROR></RESPONSE>");
  assert.equal(parsed.ok, false);
  assert.equal(parsed.missingStockItem, 'A & B');
});