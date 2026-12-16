const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeMasterExportDiagnostic } = require('../electron/master-diagnostics.cjs');

test('writes complete XML files locally and keeps full bodies out of the summary', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'purchaseflow-tally-diagnostic-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const requestBody = '<ENVELOPE><TALLYREQUEST>Export</TALLYREQUEST></ENVELOPE>';
  const responseBody = '<ENVELOPE><STOCKITEM NAME="Rice" /></ENVELOPE>';
  const diagnostic = {
    stage: 'ROW_COUNT_MISMATCH',
    counts: { xml_start_element_count: 2, parsed_row_count: 1 },
    request: { url: 'http://127.0.0.1:9000', method: 'POST', headers: { 'content-type': 'text/xml' }, body: requestBody },
    response: { http_status: 200, content_type: 'text/xml', body: responseBody },
  };

  await writeMasterExportDiagnostic(directory, diagnostic);

  assert.equal(await fs.readFile(path.join(directory, 'latest-stock-item-export-request.xml'), 'utf8'), requestBody);
  assert.equal(await fs.readFile(path.join(directory, 'latest-stock-item-export-response.xml'), 'utf8'), responseBody);
  const summary = await fs.readFile(path.join(directory, 'latest-stock-item-export-summary.json'), 'utf8');
  assert.equal(JSON.parse(summary).response.body_file, 'latest-stock-item-export-response.xml');
  assert.equal(JSON.parse(summary).response.body_characters, responseBody.length);
  assert.equal(summary.includes(requestBody), false);
  assert.equal(summary.includes(responseBody), false);
});