const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeAutoStartPreference, normalizeServerUrl, normalizeTallyPort, checkTallyConnection, parseTallyResponse, processPurchaseWithStockRecovery, makeResult } = require('../electron/core.cjs');

const mockResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
const runTallyCheck = (responses, port = 9000) => {
  const requests = [];
  const fetchMock = async (url, init) => {
    requests.push({ url, init });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  };
  return checkTallyConnection(port, fetchMock).then((result) => ({ result, requests }));
};

test('Windows startup remains disabled unless explicitly enabled', () => {
  assert.equal(normalizeAutoStartPreference(undefined), false);
  assert.equal(normalizeAutoStartPreference('true'), false);
  assert.equal(normalizeAutoStartPreference(true), true);
});

test('normalizes a secure PurchaseFlow address', () => {
  assert.equal(normalizeServerUrl('https://example.lovable.app/'), 'https://example.lovable.app');
});

test('rejects insecure non-local addresses and URL paths', () => {
  assert.throws(() => normalizeServerUrl('http://example.com'), /secure https/);
  assert.throws(() => normalizeServerUrl('https://example.com/settings'), /only the app address/);
});

test('uses the configured Tally port and defaults to 9000 only when none is set', () => {
  assert.equal(normalizeTallyPort(9123), 9123);
  assert.equal(normalizeTallyPort(undefined), 9000);
  assert.throws(() => normalizeTallyPort(0), /Tally port is invalid/);
});

test('Tally GET health check returns HTTP 200 and uses the configured local port', async () => {
  const { result, requests } = await runTallyCheck([
    mockResponse(200, '<RESPONSE>TallyPrime Server is Running</RESPONSE>'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>'),
  ], 9000);
  assert.equal(requests[0].url, 'http://127.0.0.1:9000');
  assert.equal(requests[0].init.method, 'GET');
  assert.equal(result.status, 'CONNECTED');
  assert.equal(result.httpStatus, 200);
});

test('recognizes the standard TallyPrime health response body', async () => {
  const { result } = await runTallyCheck([
    mockResponse(200, '<RESPONSE>TallyPrime Server is Running</RESPONSE>'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>'),
  ]);
  assert.match(result.message, /health check successful.*TallyPrime Server is Running/i);
});

test('posts a Tally Collection request for companies and accepts a confirmed Tally response', async () => {
  const { result, requests } = await runTallyCheck([
    mockResponse(404, 'Not found'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>'),
  ]);
  assert.equal(requests[1].init.method, 'POST');
  assert.match(requests[1].init.body, /<VERSION>1<\/VERSION>/);
  assert.match(requests[1].init.body, /<TALLYREQUEST>Export<\/TALLYREQUEST>/);
  assert.match(requests[1].init.body, /<TYPE>Collection<\/TYPE>/);
  assert.match(requests[1].init.body, /<ID>List of Companies<\/ID>/);
  assert.match(requests[1].init.body, /<COLLECTION[^>]+NAME="List of Companies"/);
  assert.match(requests[1].init.body, /<NATIVEMETHOD>Name<\/NATIVEMETHOD>/);
  assert.doesNotMatch(requests[1].init.body, /<REPORTNAME>/);
  assert.equal(result.status, 'CONNECTED');
  assert.equal(result.running, true);
});

test('extracts company count and company name from XML response', async () => {
  const { result } = await runTallyCheck([
    mockResponse(200, '<RESPONSE>not the health response</RESPONSE>'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><COMPANY NAME="THAMARAI TRADERS"><NAME>THAMARAI TRADERS</NAME></COMPANY></TALLYMESSAGE></DATA></BODY></ENVELOPE>'),
  ]);
  assert.equal(result.status, 'CONNECTED');
  assert.equal(result.companyCount, 1);
  assert.equal(result.company, 'THAMARAI TRADERS');
  assert.deepEqual(result.companies, ['THAMARAI TRADERS']);
  assert.match(result.message, /Company detected: THAMARAI TRADERS/);
});

test('reports every Tally company for explicit company selection in PurchaseFlow', async () => {
  const { result } = await runTallyCheck([
    mockResponse(404, 'Not found'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><COMPANY NAME="THAMARAI TRADERS"><NAME>THAMARAI TRADERS</NAME></COMPANY><COMPANY NAME="BRANCH"><NAME>BRANCH</NAME></COMPANY></TALLYMESSAGE></DATA></BODY></ENVELOPE>'),
  ]);

  assert.deepEqual(result.companies, ['THAMARAI TRADERS', 'BRANCH']);
});

test('reports Tally LINEERROR text instead of a generic connection failure', async () => {
  const { result } = await runTallyCheck([
    mockResponse(200, '<RESPONSE>TallyPrime Server is Running</RESPONSE>'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><LINEERROR>Company is not selected</LINEERROR></BODY></ENVELOPE>'),
  ]);
  assert.equal(result.status, 'TALLY_ERROR');
  assert.equal(result.running, true);
  assert.match(result.error, /Company is not selected/);
});

test('reports HTTP 500 with status and a bounded response preview', async () => {
  const { result } = await runTallyCheck([
    mockResponse(200, '<RESPONSE>TallyPrime Server is Running</RESPONSE>'),
    mockResponse(500, '<RESPONSE>Internal Tally error</RESPONSE>'),
  ]);
  assert.equal(result.status, 'HTTP_ERROR');
  assert.equal(result.httpStatus, 500);
  assert.match(result.error, /HTTP status: 500/);
  assert.match(result.error, /Internal Tally error/);
});

test('reports HTTP 404 rather than treating it as a connection refusal', async () => {
  const { result } = await runTallyCheck([
    mockResponse(404, 'Unknown endpoint'),
    mockResponse(404, 'Unknown endpoint'),
  ]);
  assert.equal(result.status, 'HTTP_ERROR');
  assert.equal(result.httpStatus, 404);
  assert.match(result.error, /HTTP status: 404/);
});

test('reports connection refused with the original error code and message', async () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9000'), { code: 'ECONNREFUSED' });
  const { result } = await runTallyCheck([refused, refused]);
  assert.equal(result.status, 'CONNECTION_FAILED');
  assert.match(result.error, /Connection refused/);
  assert.match(result.error, /ECONNREFUSED/);
});

test('reports DNS and network failures with their original error code', async () => {
  const networkError = Object.assign(new Error('temporary name resolution failure'), { code: 'EAI_AGAIN' });
  const { result } = await runTallyCheck([networkError, networkError]);
  assert.equal(result.status, 'CONNECTION_FAILED');
  assert.match(result.error, /DNS\/network error/);
  assert.match(result.error, /EAI_AGAIN/);
});

test('reports Tally connection timeouts distinctly', async () => {
  const timeout = Object.assign(new Error('Tally probe exceeded 3.5 seconds'), { name: 'TimeoutError', code: 'ETIMEDOUT' });
  const { result } = await runTallyCheck([timeout, timeout]);
  assert.equal(result.status, 'CONNECTION_FAILED');
  assert.match(result.error, /Connection timeout/);
  assert.match(result.error, /ETIMEDOUT/);
});

test('reports an empty Tally XML response as invalid', async () => {
  const { result } = await runTallyCheck([mockResponse(404, 'Not found'), mockResponse(200, '')]);
  assert.equal(result.status, 'INVALID_RESPONSE');
  assert.match(result.error, /empty response/i);
});

test('reports malformed XML as invalid rather than connected', async () => {
  const { result } = await runTallyCheck([mockResponse(404, 'Not found'), mockResponse(200, '<ENVELOPE><BODY></ENVELOPE>')]);
  assert.equal(result.status, 'INVALID_RESPONSE');
  assert.match(result.error, /malformed XML/i);
});

test('reports unexpected XML roots instead of treating arbitrary XML as Tally', async () => {
  const { result } = await runTallyCheck([mockResponse(404, 'Not found'), mockResponse(200, '<OTHER><BODY /></OTHER>')]);
  assert.equal(result.status, 'INVALID_RESPONSE');
  assert.match(result.error, /unexpected XML response/i);
});

test('does not treat an unconfirmed empty XML envelope as a successful connection', async () => {
  const { result } = await runTallyCheck([
    mockResponse(404, 'Not found'),
    mockResponse(200, '<ENVELOPE><BODY><DATA /></BODY></ENVELOPE>'),
  ]);
  assert.equal(result.status, 'INVALID_RESPONSE');
  assert.match(result.error, /did not confirm the company-list request/i);
});

test('rejects a Tally XML response with status zero even when HTTP returns 200', async () => {
  const { result } = await runTallyCheck([
    mockResponse(404, 'Not found'),
    mockResponse(200, '<ENVELOPE><HEADER><STATUS>0</STATUS></HEADER><BODY><DATA /></BODY></ENVELOPE>'),
  ]);
  assert.equal(result.status, 'TALLY_ERROR');
  assert.equal(result.httpStatus, 200);
  assert.match(result.error, /Tally status: 0/);
});

test('accepts XML only when Tally reports a created or altered voucher', () => {
  assert.equal(parseTallyResponse('<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><LASTVCHID>PV-2</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>').ok, true);
  const failed = parseTallyResponse('<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LINEERROR>Unknown party ledger</LINEERROR></RESPONSE>');
  assert.equal(failed.ok, false);
  assert.match(failed.errors[0], /Unknown party ledger/);
});

test('captures all import counters and reports an exception without inventing a LINEERROR', () => {
  const raw = '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LASTVCHID>0</LASTVCHID><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>';
  const parsed = parseTallyResponse(raw);

  assert.equal(parsed.ok, false);
  assert.equal(parsed.status, null);
  assert.equal(parsed.voucherNumber, null);
  assert.deepEqual(parsed.summary, {
    status: null, created: 0, altered: 0, errors: 0, cancelled: 0, exceptions: 1,
    line_errors: [], voucher_number: null,
  });
  assert.match(parsed.errors.join(' '), /EXCEPTIONS=1/);
  assert.match(parsed.errors.join(' '), /no LINEERROR explanation/);
});

test('STATUS zero, cancellation and nested LINEERROR text prevent success', () => {
  const rejected = parseTallyResponse('<RESPONSE><STATUS>0</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>');
  const cancelled = parseTallyResponse('<RESPONSE><STATUS>1</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><CANCELLED>1</CANCELLED></RESPONSE>');
  const lineError = parseTallyResponse('<RESPONSE><CREATED>0</CREATED><LINEERROR><![CDATA[Unknown & inactive Stock Item]]></LINEERROR></RESPONSE>');

  assert.equal(rejected.ok, false);
  assert.match(rejected.errors.join(' '), /STATUS=0/);
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.errors.join(' '), /CANCELLED=1/);
  assert.equal(lineError.ok, false);
  assert.deepEqual(lineError.summary.line_errors, ['Unknown & inactive Stock Item']);
});

test('accepts JSON success and rejects JSON errors', () => {
  assert.equal(parseTallyResponse('{"body":{"data":{"created":1,"altered":0,"lastvchid":"V-9"}}}').voucherNumber, 'V-9');
  assert.equal(parseTallyResponse('{"created":0,"errors":["Bad item"]}').ok, false);
});

test('reads native Tally JSON keys regardless of casing and underscores', () => {
  const parsed = parseTallyResponse('\uFEFF{"BODY":{"DATA":{"CREATED":1,"ALTERED":0,"LASTVCH_ID":"V-10","ERRORS":0}}}');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.voucherNumber, 'V-10');
});

test('numeric Tally error counts are not shown as error messages', () => {
  const parsed = parseTallyResponse('{"created":0,"altered":0,"errors":2}');
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.errors, ['TallyPrime reported ERRORS=2 without a LINEERROR explanation.']);
});

test('malformed JSON keeps the result unconfirmed without asking to change connection settings', () => {
  const parsed = parseTallyResponse('{"created":1,');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /Purchase Register before retrying/);
  assert.doesNotMatch(parsed.errors[0], /JSONEx or XML/);
});

test('result payload includes queue identity and success only after parsed confirmation', () => {
  const job = { purchase_id: 'purchase-id', idempotency_key: 'company:purchase-id' };
  const result = makeResult(job, { ok: true, voucherNumber: 'V-9', response: '<RESPONSE />' });
  assert.equal(result.result, 'SUCCESS');
  assert.equal(result.tally_voucher_number, 'V-9');
  assert.equal(makeResult(job, { ok: false, errors: ['Not accepted'] }).result, 'FAILED');
});

test('result payload carries the parsed import summary and complete raw Tally response', () => {
  const raw = '<RESPONSE><STATUS>1</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><LASTVCHID>PV-9</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>';
  const parsed = parseTallyResponse(raw);
  const result = makeResult({ purchase_id: 'purchase-id', idempotency_key: 'company:purchase-id' }, { ...parsed, response: raw });

  assert.equal(result.result, 'SUCCESS');
  assert.equal(result.tally_response, raw);
  assert.equal(result.tally_import_summary.voucher_number, 'PV-9');
});

test('the purchase Bridge returns the full Tally response and exception summary to PurchaseFlow', async () => {
  const raw = '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LASTVCHID>0</LASTVCHID><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>';
  const job = { port: 9000, mode: 'XML', payload: '<ENVELOPE />' };
  const result = await processPurchaseWithStockRecovery(job, async () => mockResponse(200, raw));

  assert.equal(result.ok, false);
  assert.equal(result.response, raw);
  assert.equal(result.summary.exceptions, 1);
  assert.match(result.errors.join(' '), /EXCEPTIONS=1/);
});

test('purchase result includes exact outgoing payload, local target, HTTP status and timestamps', async () => {
  const raw = '<RESPONSE><STATUS>1</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>PV-25</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>';
  const job = { purchase_id: 'purchase-id', idempotency_key: 'company:purchase-id', attempt_number: 3, mode: 'XML', port: 9123, tally_company: 'Sample Traders', bridge_active_company: 'Sample Traders', bridge_version: '1.2.1', payload: '<ENVELOPE><VOUCHER>exact</VOUCHER></ENVELOPE>' };
  const outcome = await processPurchaseWithStockRecovery(job, async (url) => {
    assert.equal(url, 'http://127.0.0.1:9123');
    return mockResponse(200, raw);
  });
  const result = makeResult(job, outcome);

  assert.equal(result.tally_diagnostic.tally_host, '127.0.0.1');
  assert.equal(result.tally_diagnostic.tally_port, 9123);
  assert.equal(result.tally_diagnostic.request_payload, job.payload);
  assert.equal(result.tally_diagnostic.http_status, 200);
  assert.equal(result.tally_diagnostic.request_format, 'XML');
  assert.equal(result.tally_diagnostic.target_company, 'Sample Traders');
  assert.equal(result.tally_diagnostic.bridge_active_company, 'Sample Traders');
  assert.equal(result.tally_diagnostic.bridge_version, '1.2.1');
  assert.ok(result.tally_diagnostic.request_started_at);
  assert.ok(result.tally_diagnostic.response_received_at);
});

test('purchase result records a failed local Tally connection without inventing an HTTP status', async () => {
  const job = { purchase_id: 'purchase-id', idempotency_key: 'company:purchase-id', mode: 'XML', port: 9000, payload: '<ENVELOPE />' };
  const outcome = await processPurchaseWithStockRecovery(job, async () => { throw new Error('connect ECONNREFUSED'); });
  const result = makeResult(job, outcome);

  assert.equal(result.result, 'FAILED');
  assert.equal(result.tally_diagnostic.connection_status, 'FAILED');
  assert.equal(result.tally_diagnostic.http_status, null);
  assert.equal(result.tally_diagnostic.request_payload, job.payload);
});
