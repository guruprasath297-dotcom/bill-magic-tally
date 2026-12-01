import { strict as assert } from "node:assert";
import { test } from "node:test";
import { verifyBridgeReportedResult } from "./responseParser.ts";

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
});