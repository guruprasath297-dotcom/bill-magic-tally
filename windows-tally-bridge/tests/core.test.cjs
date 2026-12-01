const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeServerUrl, normalizeTallyPort, parseTallyResponse, makeResult } = require('../electron/core.cjs');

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

test('accepts XML only when Tally reports a created or altered voucher', () => {
  assert.equal(parseTallyResponse('<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><LASTVCHID>PV-2</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>').ok, true);
  const failed = parseTallyResponse('<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LINEERROR>Unknown party ledger</LINEERROR></RESPONSE>');
  assert.equal(failed.ok, false);
  assert.match(failed.errors[0], /Unknown party ledger/);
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
  assert.deepEqual(parsed.errors, ['TallyPrime reported an import error.']);
});

test('malformed JSON keeps the result unconfirmed and warns before retry', () => {
  const parsed = parseTallyResponse('{"created":1,');
  assert.equal(parsed.ok, false);
  assert.match(parsed.errors[0], /Purchase Register before retrying/);
  assert.match(parsed.errors[0], /JSONEx or XML/);
});

test('result payload includes queue identity and success only after parsed confirmation', () => {
  const job = { purchase_id: 'purchase-id', idempotency_key: 'company:purchase-id' };
  const result = makeResult(job, { ok: true, voucherNumber: 'V-9', response: '<RESPONSE />' });
  assert.equal(result.result, 'SUCCESS');
  assert.equal(result.tally_voucher_number, 'V-9');
  assert.equal(makeResult(job, { ok: false, errors: ['Not accepted'] }).result, 'FAILED');
});
