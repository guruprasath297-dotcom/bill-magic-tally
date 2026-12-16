import { strict as assert } from "node:assert";
import { test } from "node:test";
import { classifyTallySyncDiagnostic, readTallyImportDetails } from "./sync-diagnostics";

const base = {
  result: "FAILED",
  rawResponse: null,
  httpStatus: null,
  connectionStatus: "UNKNOWN" as const,
  failureReason: null,
  responseTruncated: false,
};

test("keeps unexplained Tally exceptions in Verification Required", () => {
  const response = "<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>0</LASTVCHID><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>";
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: response, httpStatus: 200, connectionStatus: "CONNECTED" }), "VERIFICATION_REQUIRED");
});

test("records Tally import counters and the actual voucher id without treating zero as a voucher", () => {
  const details = readTallyImportDetails("<RESPONSE><STATUS>1</STATUS><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>2</DELETED><LASTVCHID>PV-18</LASTVCHID><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>");
  assert.deepEqual(details, {
    status: "1", created: 1, altered: 0, deleted: 2, errors: 0, cancelled: 0, exceptions: 0,
    last_vchid: "PV-18", line_errors: [],
  });
  assert.equal(readTallyImportDetails("<RESPONSE><CREATED>0</CREATED><LASTVCHID>0</LASTVCHID></RESPONSE>")?.last_vchid, null);
});

test("classifies explicit connection, company, supplier, item and unit failures from Tally evidence", () => {
  assert.equal(classifyTallySyncDiagnostic({ ...base, connectionStatus: "FAILED", failureReason: "TallyPrime connection timeout." }), "BRIDGE_CONNECTION_FAILED");
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: "<RESPONSE><LINEERROR>Company THAMARAI STORE was not found</LINEERROR></RESPONSE>", httpStatus: 200, connectionStatus: "CONNECTED" }), "TALLY_COMPANY_NOT_FOUND");
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: "<RESPONSE><LINEERROR>Ledger 'VIJAYA MARKETING' does not exist</LINEERROR></RESPONSE>", httpStatus: 200, connectionStatus: "CONNECTED", supplierLedgerName: "VIJAYA MARKETING" }), "SUPPLIER_LEDGER_ERROR");
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: "<RESPONSE><LINEERROR>Stock Item 'MELODY 100P' does not exist</LINEERROR></RESPONSE>", httpStatus: 200, connectionStatus: "CONNECTED" }), "STOCK_ITEM_ERROR");
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: "<RESPONSE><LINEERROR>Unit 'CS' is not found</LINEERROR></RESPONSE>", httpStatus: 200, connectionStatus: "CONNECTED" }), "UNIT_ERROR");
});

test("uses XML Import Failed only when Tally reports an explicit import failure", () => {
  const response = "<RESPONSE><STATUS>0</STATUS><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Voucher type is invalid</LINEERROR></RESPONSE>";
  assert.equal(classifyTallySyncDiagnostic({ ...base, rawResponse: response, httpStatus: 200, connectionStatus: "CONNECTED", failureReason: "Voucher type is invalid" }), "XML_IMPORT_FAILED");
  assert.equal(classifyTallySyncDiagnostic({ ...base, result: "SUCCESS", rawResponse: "<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>", httpStatus: 200, connectionStatus: "CONNECTED" }), "VOUCHER_CREATED");
});