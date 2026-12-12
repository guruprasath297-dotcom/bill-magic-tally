const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMasterCollectionRequest,
  extractMasterRows,
  synchronizeTallyMasters,
} = require('../electron/core.cjs');

const mockResponse = (body) => ({ ok: true, status: 200, text: async () => body });
const response = (tag, name, fields = '') => `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><${tag} NAME="${name}"><NAME>${name}</NAME>${fields}</${tag}></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;

test('master XML exports cover all six types and target the configured Tally company', () => {
  const cases = [
    ['STOCK_ITEM', 'Stock Item'],
    ['LEDGER', 'Ledger'],
    ['UNIT', 'Unit'],
    ['STOCK_GROUP', 'Stock Group'],
    ['LEDGER_GROUP', 'Group'],
    ['GODOWN', 'Godown'],
  ];

  for (const [type, tallyType] of cases) {
    const xml = buildMasterCollectionRequest(type, 'Thamarai & Traders');
    assert.ok(xml.includes(`<TYPE>${tallyType}</TYPE>`));
    assert.ok(xml.includes(`<COLLECTION`));
    assert.ok(xml.includes('<SVCURRENTCOMPANY>Thamarai &amp; Traders</SVCURRENTCOMPANY>'));
    assert.ok(xml.includes('<NATIVEMETHOD>GUID</NATIVEMETHOD>'));
    assert.ok(xml.includes('<NATIVEMETHOD>AlterID</NATIVEMETHOD>'));
  }
});

test('incremental XML filters to Tally alteration IDs greater than the saved cursor', () => {
  const xml = buildMasterCollectionRequest('LEDGER', 'Thamarai Traders', 409);

  assert.ok(xml.includes('<FILTERS>PurchaseFlowAltered</FILTERS>'));
  assert.ok(xml.includes('$AlterID &gt; 409'));
  assert.throws(() => buildMasterCollectionRequest('LEDGER', 'Thamarai Traders', -1), /cursor is invalid/);
});

test('stock and ledger XML parsing retains stable GUIDs, alteration IDs, GST, HSN and group data', () => {
  const stock = extractMasterRows(response('STOCKITEM', 'Rice &amp; Flour', '<GUID>item-guid</GUID><ALTERID>12</ALTERID><BASEUNITS>Kg</BASEUNITS><PARENT>Staples</PARENT><HSNCODE>1006</HSNCODE><GSTRATE>5</GSTRATE><GSTRATE>5</GSTRATE><DESCRIPTION.LIST><DESCRIPTION>Fine rice</DESCRIPTION></DESCRIPTION.LIST>'), 'STOCK_ITEM');
  const ledger = extractMasterRows(response('LEDGER', 'Supplier One', '<GUID>ledger-guid</GUID><ALTERID>25</ALTERID><PARENT>Sundry Creditors</PARENT><PARTYGSTIN>29ABCDE1234F1Z5</PARTYGSTIN>'), 'LEDGER');

  assert.deepEqual(stock[0], {
    name: 'Rice & Flour', unit: 'Kg', parent: 'Staples', base_unit: 'Kg', parent_group: 'Staples', hsn_code: '1006', gst_rate: 5,
    description: 'Fine rice', tally_guid: 'item-guid', alter_id: 12,
  });
  assert.deepEqual(ledger[0], { name: 'Supplier One', parent: 'Sundry Creditors', parent_group: 'Sundry Creditors', gstin: '29ABCDE1234F1Z5', tally_guid: 'ledger-guid', alter_id: 25 });
});

test('a complete sync sends bounded batches and reports all six sets before final completion', async () => {
  const types = [
    ['STOCK_ITEM', response('STOCKITEM', 'Item One', '<GUID>item-1</GUID><ALTERID>21</ALTERID><BASEUNITS>Pcs</BASEUNITS>')],
    ['LEDGER', response('LEDGER', 'Supplier One', '<GUID>ledger-1</GUID><ALTERID>22</ALTERID>')],
    ['UNIT', response('UNIT', 'Pcs', '<GUID>unit-1</GUID><ALTERID>23</ALTERID><DECIMALPLACES>0</DECIMALPLACES>')],
    ['STOCK_GROUP', response('STOCKGROUP', 'Primary', '<GUID>sg-1</GUID><ALTERID>24</ALTERID>')],
    ['LEDGER_GROUP', response('GROUP', 'Sundry Creditors', '<GUID>lg-1</GUID><ALTERID>25</ALTERID>')],
    ['GODOWN', response('GODOWN', 'Main', '<GUID>godown-1</GUID><ALTERID>26</ALTERID>')],
  ];
  const responses = types.map(([, body]) => body);
  const events = [];
  const fetchMock = async () => mockResponse(responses.shift());

  const result = await synchronizeTallyMasters(
    { id: 'run-1', sync_mode: 'FULL', since_alter_id: 0, company: 'Thamarai Traders', port: 9000 },
    fetchMock,
    async (event) => { events.push(event); },
  );

  assert.deepEqual(result.counts, { STOCK_ITEM: 1, LEDGER: 1, UNIT: 1, STOCK_GROUP: 1, LEDGER_GROUP: 1, GODOWN: 1 });
  assert.equal(events.filter((event) => event.event === 'batch').length, 6);
  assert.equal(events.filter((event) => event.event === 'type_complete').length, 6);
  assert.equal(events.at(-1)?.event, 'complete');
  assert.equal(events.at(-1)?.max_alter_id, 26);
});

test('an unsuccessful master export aborts before completion', async () => {
  const events = [];
  const fetchMock = async () => mockResponse('<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>');

  await assert.rejects(() => synchronizeTallyMasters(
    { id: 'run-1', sync_mode: 'FULL', since_alter_id: 0, company: 'Thamarai Traders', port: 9000 },
    fetchMock,
    async (event) => { events.push(event); },
  ), /did not confirm the STOCK ITEM export/);
  assert.equal(events.some((event) => event.event === 'complete'), false);
});

test('master uploads are split into batches of at most 200 rows', async () => {
  const items = Array.from({ length: 205 }, (_, index) => `<TALLYMESSAGE><STOCKITEM NAME="Item ${index}"><NAME>Item ${index}</NAME><ALTERID>${index + 1}</ALTERID></STOCKITEM></TALLYMESSAGE>`).join('');
  const stockResponse = `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA>${items}</DATA></BODY></ENVELOPE>`;
  const emptyResponse = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>';
  const responses = [stockResponse, emptyResponse, emptyResponse, emptyResponse, emptyResponse, emptyResponse];
  const events = [];

  await synchronizeTallyMasters(
    { id: 'run-1', sync_mode: 'FULL', since_alter_id: 0, company: 'Thamarai Traders', port: 9000 },
    async () => mockResponse(responses.shift()),
    async (event) => { events.push(event); },
  );

  const stockBatches = events.filter((event) => event.event === 'batch' && event.master_type === 'STOCK_ITEM');
  assert.deepEqual(stockBatches.map((event) => event.records.length), [200, 5]);
});