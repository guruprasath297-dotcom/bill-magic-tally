import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getTallyRetryBlockReason, parseImportResponse, verifyBridgeReportedResult } from "./responseParser.ts";

test("accepts bridge success only when Tally confirms a created voucher", () => {
  const result = verifyBridgeReportedResult("SUCCESS", '{"BODY":{"DATA":{"CREATED":1,"LASTVCH_ID":"V-10","ERRORS":0}}}');
  assert.equal(result.finalResult, "SUCCESS");
  assert.equal(result.parsed?.voucherNumber, "V-10");
});

test("rejects an unconfirmed bridge success and preserves its reason", () => {
  const malformed = verifyBridgeReportedResult("SUCCESS", '{"created":1,');
  assert.equal(malformed.finalResult, "FAILED");
  assert.match(malformed.errorMessage ?? "", /malformed JSON/);

  const missing = verifyBridgeReportedResult("SUCCESS", null);
  assert.equal(missing.finalResult, "FAILED");
  assert.match(missing.errorMessage ?? "", /did not confirm/);
});

test("does not upgrade a failed bridge result from response text alone", () => {
  const result = verifyBridgeReportedResult("FAILED", '{"created":1,"errors":0}');
  assert.equal(result.finalResult, "FAILED");
  assert.equal(verifyBridgeReportedResult("FAILED", null).errorMessage, null);
});

test("captures Tally counters and missing LINEERROR without inventing a rejection reason", () => {
  const raw = "<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LASTVCHID>0</LASTVCHID><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>";
  const result = verifyBridgeReportedResult("SUCCESS", raw);

  assert.equal(result.finalResult, "FAILED");
  assert.deepEqual(result.parsed?.summary, {
    status: null, created: 0, altered: 0, errors: 0, cancelled: 0, exceptions: 1,
    line_errors: [], voucher_number: null,
  });
  assert.match(result.errorMessage ?? "", /EXCEPTIONS=1/);
  assert.match(result.errorMessage ?? "", /no LINEERROR explanation/);
});

test("negative Tally status and cancellation prevent success even when counts look positive", () => {
  const rejected = parseImportResponse("<RESPONSE><STATUS>0</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>");
  const cancelled = parseImportResponse("<RESPONSE><STATUS>1</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><CANCELLED>1</CANCELLED></RESPONSE>");

  assert.equal(rejected.ok, false);
  assert.match(rejected.errors.join(" "), /STATUS=0/);
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.errors.join(" "), /CANCELLED=1/);
});

test("decodes and retains the actual Tally LINEERROR and ignores voucher number zero", () => {
  const parsed = parseImportResponse("<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><LASTVCHID>0</LASTVCHID><LINEERROR>Unknown &amp; inactive Stock Item</LINEERROR></RESPONSE>");

  assert.equal(parsed.voucherNumber, null);
  assert.deepEqual(parsed.lineErrors, ["Unknown & inactive Stock Item"]);
  assert.match(parsed.errors.join(" "), /Unknown & inactive Stock Item/);
});

test("retry requires an explicit register check and blocks when Tally reported a created or altered voucher", () => {
  const uncertain = "<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>";
  const possibleCreate = "<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS></RESPONSE>";

  assert.match(getTallyRetryBlockReason(uncertain, false) ?? "", /Purchase Register/);
  assert.equal(getTallyRetryBlockReason(uncertain, true), null);
  assert.match(getTallyRetryBlockReason(possibleCreate, true) ?? "", /duplicate/);
});
