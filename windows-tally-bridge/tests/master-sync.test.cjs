const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMasterCollectionRequest,
  extractMasterRows,
  readTallyMasterSet,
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
  const collectionEnd = xml.indexOf('</COLLECTION>');
  const formulaStart = xml.indexOf('&lt;SYSTEM');

  assert.ok(xml.includes('<FILTERS>PurchaseFlowAltered</FILTERS>'));
  assert.ok(xml.includes('$AlterID &gt; 409'));
  assert.ok(formulaStart > collectionEnd, 'the TDL formula belongs beside the collection, not inside it');
  assert.throws(() => buildMasterCollectionRequest('LEDGER', 'Thamarai Traders', -1), /cursor is invalid/);
});

test('a valid XML export without STATUS is accepted only when complete master records are present', async () => {
  const body = '<ENVELOPE><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="Rice"><NAME>Rice</NAME><GUID>g-1</GUID><ALTERID>12</ALTERID><BASEUNITS>Kg</BASEUNITS></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>';
  const result = await readTallyMasterSet(9000, 'STOCK_ITEM', 'Thamarai Traders', 0, async () => mockResponse(body));

  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.name, 'Rice');
  assert.equal(result.statusConfirmed, false);
});

test('an HTTP 200 with no STATUS and no actual master rows is not a successful export', async () => {
  const body = '<ENVELOPE><HEADER><VERSION>1</VERSION></HEADER><BODY><DATA /></BODY></ENVELOPE>';

  await assert.rejects(() => readTallyMasterSet(9000, 'STOCK_ITEM', 'Thamarai Traders', 0, async () => mockResponse(body)), /HTTP 200; STATUS=missing; ERRORS=0; parsed 0\/0 STOCK ITEM rows/);
});

test('an incomplete Stock Item export saves the exact XML and locates a paired record without a name', async () => {
  const body = '<ENVELOPE>\n<BODY>\n<DATA>\n<STOCKITEM>\n<GUID>missing-name</GUID>\n</STOCKITEM>\n</DATA>\n</BODY>\n</ENVELOPE>';
  let diagnostic;

  await assert.rejects(() => readTallyMasterSet(
    9000,
    'STOCK_ITEM',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
    async (captured) => { diagnostic = captured; },
  ), /parsed 0\/1 STOCK ITEM rows/);

  assert.equal(diagnostic?.response.body, body);
  assert.equal(diagnostic?.request.method, 'POST');
  assert.equal(diagnostic?.request.headers['content-type'], 'text/xml; charset=utf-8');
  assert.equal(diagnostic?.counts.raw_regex_start_tag_count, 1);
  assert.equal(diagnostic?.counts.xml_start_element_count, 1);
  assert.equal(diagnostic?.counts.paired_element_count, 1);
  assert.equal(diagnostic?.counts.parsed_row_count, 0);
  assert.deepEqual(diagnostic?.counts.skipped_records.map(({ record_index, line, column }) => ({ record_index, line, column })), [
    { record_index: 1, line: 4, column: 1 },
  ]);
  assert.equal(diagnostic?.counts.unmatched_start_tags.length, 0);
});

test('Stock Item XML counting ignores tag-shaped text in comments and saves the counter discrepancy', async () => {
  const body = '<ENVELOPE>\n<BODY><DATA>\n<!-- <STOCKITEM NAME="not-a-record"> -->\n<STOCKITEM NAME="Rice"><NAME>Rice</NAME></STOCKITEM>\n</DATA></BODY>\n</ENVELOPE>';
  let diagnostic;

  const result = await readTallyMasterSet(
    9000,
    'STOCK_ITEM',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
    async (captured) => { diagnostic = captured; },
  );

  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.name, 'Rice');
  assert.equal(diagnostic?.stage, 'RAW_COUNTER_DISAGREEMENT');
  assert.equal(diagnostic?.counts.raw_regex_start_tag_count, 2);
  assert.equal(diagnostic?.counts.xml_start_element_count, 1);
  assert.equal(diagnostic?.counts.paired_element_count, 1);
  assert.equal(diagnostic?.counts.parsed_row_count, 1);
  assert.equal(diagnostic?.counts.non_element_tag_matches.length, 1);
  assert.equal(diagnostic?.counts.non_element_tag_matches[0]?.line, 3);
  assert.equal(diagnostic?.response.body, body);
});

test('Ledger extraction ignores tag-shaped text in XML comments too', () => {
  const body = '<ENVELOPE><BODY><DATA><!-- <LEDGER NAME="not-a-ledger"> --><LEDGER NAME="Supplier"><NAME>Supplier</NAME><PARENT>Sundry Creditors</PARENT></LEDGER></DATA></BODY></ENVELOPE>';
  const rows = extractMasterRows(body, 'LEDGER');
  assert.deepEqual(rows.map((row) => row.name), ['Supplier']);
});

test('namespace-prefixed Stock Items count as XML records and cannot be silently omitted', async () => {
  const body = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><STOCKITEM NAME="Rice"><NAME>Rice</NAME></STOCKITEM><T:STOCKITEM xmlns:T="urn:tally" NAME="Flour"><T:NAME>Flour</T:NAME></T:STOCKITEM></DATA></BODY></ENVELOPE>';
  let diagnostic;

  await assert.rejects(() => readTallyMasterSet(
    9000,
    'STOCK_ITEM',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
    async (captured) => { diagnostic = captured; },
  ), /parsed 1\/2 STOCK ITEM rows/);

  assert.equal(diagnostic?.counts.xml_start_element_count, 2);
  assert.equal(diagnostic?.counts.unprefixed_start_element_count, 1);
  assert.equal(diagnostic?.counts.parsed_row_count, 1);
  assert.equal(diagnostic?.counts.namespace_prefixed_start_tags[0]?.qualified_name, 'T:STOCKITEM');
  assert.equal(diagnostic?.counts.unmatched_start_tags[0]?.record_index, 2);
});

test('namespace-prefixed Ledgers also fail closed instead of disappearing from a full snapshot', async () => {
  const body = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><LEDGER NAME="Supplier One"><NAME>Supplier One</NAME></LEDGER><T:LEDGER xmlns:T="urn:tally" NAME="Supplier Two"><T:NAME>Supplier Two</T:NAME></T:LEDGER></DATA></BODY></ENVELOPE>';

  await assert.rejects(() => readTallyMasterSet(
    9000,
    'LEDGER',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
  ), /parsed 1\/2 LEDGER rows/);
});

test('Ledger-shaped CDATA cannot substitute for an unpaired real Ledger element', async () => {
  const body = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><![CDATA[<LEDGER NAME="fake">]]><LEDGER NAME="Supplier"><NAME>Supplier</NAME></LEDGER></DATA></BODY></ENVELOPE>';

  await assert.rejects(() => readTallyMasterSet(
    9000,
    'LEDGER',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
  ), /incomplete LEDGER export/);
});

test('malformed Stock Item XML is captured with parser error and source line/column', async () => {
  const body = '<ENVELOPE>\n<BODY>\n<DATA>\n<STOCKITEM NAME="Rice">\n</LEDGER>\n</DATA>\n</BODY>\n</ENVELOPE>';
  let diagnostic;

  await assert.rejects(() => readTallyMasterSet(
    9000,
    'STOCK_ITEM',
    'Thamarai Traders',
    0,
    async () => mockResponse(body),
    async (captured) => { diagnostic = captured; },
  ), /malformed XML/);

  assert.equal(diagnostic?.stage, 'XML_INVALID');
  assert.equal(diagnostic?.response.body, body);
  assert.match(diagnostic?.xml_validation.error, /malformed XML/);
  assert.equal(diagnostic?.xml_validation.line, 5);
  assert.equal(diagnostic?.xml_validation.column, 1);
  assert.equal(diagnostic?.counts.unmatched_start_tags[0]?.record_index, 1);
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
  assert.equal(events.filter((event) => event.event === 'type_start').length, 6);
  assert.equal(events.filter((event) => event.event === 'type_complete').length, 6);
  assert.equal(events.filter((event) => event.event === 'type_failed').length, 0);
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
  assert.equal(events.some((event) => event.event === 'type_failed' && event.master_type === 'STOCK_ITEM'), true);
});

test('an incomplete Stock Item export sends no batch or completion event and does not upload raw XML', async () => {
  const body = '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><STOCKITEM NAME="Rice"><NAME>Rice</NAME></STOCKITEM><STOCKITEM><GUID>unnamed</GUID></STOCKITEM></DATA></BODY></ENVELOPE>';
  const cloudEvents = [];
  let localDiagnostic;

  await assert.rejects(() => synchronizeTallyMasters(
    { id: 'run-incomplete-stock', sync_mode: 'FULL', since_alter_id: 0, company: 'Thamarai Traders', port: 9000 },
    async () => mockResponse(body),
    async (event) => { cloudEvents.push(event); },
    () => {},
    async (diagnostic) => { localDiagnostic = diagnostic; },
  ), /parsed 1\/2 STOCK ITEM rows/);

  assert.equal(localDiagnostic?.response.body, body);
  assert.equal(cloudEvents.some((event) => event.event === 'batch'), false);
  assert.equal(cloudEvents.some((event) => event.event === 'complete'), false);
  assert.equal(cloudEvents.some((event) => event.event === 'type_failed'), true);
  assert.equal(JSON.stringify(cloudEvents).includes('<ENVELOPE>'), false);
});

test('HTTP 200 with STATUS 0 and parseable rows is not accepted as a successful export', async () => {
  const body = '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="Not Confirmed"><NAME>Not Confirmed</NAME><ALTERID>9</ALTERID></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>';

  await assert.rejects(() => readTallyMasterSet(9000, 'STOCK_ITEM', 'Thamarai Traders', 0, async () => mockResponse(body)), /STATUS=0; ERRORS=0; parsed 1\/1 STOCK ITEM rows/);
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