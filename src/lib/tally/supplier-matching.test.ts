import { strict as assert } from "node:assert";
import { test } from "node:test";
import { findLinkedPurchaseFlowSupplier, isTallySupplierLedger, matchTallySupplierByGstin, tallySupplierLedgerValidationError } from "./supplier-matching.ts";

const ledger = (name: string, parent_group = "SUNDRY CREDITORS", gstin: string | null = null) => ({ name, parent_group, gstin, is_active: true });
const supplier = (id: string, name: string, gstin: string | null, tally_ledger_name: string | null) => ({ id, name, gstin, tally_ledger_name });

test("an exact GSTIN preselects one active Tally Sundry Creditors ledger", () => {
  const result = matchTallySupplierByGstin(
    " 33AAABC1234D1Z5 ", true,
    [ledger("Sundry Debtor", "SUNDRY DEBTORS", "33AAABC1234D1Z5"), ledger("Supplier A", "SUNDRY CREDITORS", "33AAABC1234D1Z5")],
    [],
  );
  assert.equal(result.status, "MATCHED");
  assert.equal(result.tally_ledger_name, "Supplier A");
  assert.equal(result.method, "TALLY_GSTIN");
});

test("PurchaseFlow GSTIN data cannot auto-match a Tally Ledger when Tally did not export its GSTIN", () => {
  const result = matchTallySupplierByGstin(
    "33AAABC1234D1Z5", true,
    [ledger("Supplier A")],
    [supplier("s1", "Supplier A", "33AAABC1234D1Z5", "Supplier A")],
  );
  assert.equal(result.status, "NOT_FOUND");
  assert.equal(result.tally_ledger_name, null);
});

test("an exact Tally GSTIN may link only one compatible existing local supplier record", () => {
  const result = matchTallySupplierByGstin(
    "33AAABC1234D1Z5", true,
    [ledger("Supplier A", "SUNDRY CREDITORS", "33AAABC1234D1Z5")],
    [supplier("s1", "Supplier A", "33AAABC1234D1Z5", "Supplier A")],
  );
  assert.equal(result.status, "MATCHED");
  assert.equal(result.method, "TALLY_GSTIN");
  assert.equal(result.supplier_id, "s1");
  assert.equal(result.tally_supplier_gstin, "33AAABC1234D1Z5");
});

test("an exact supplier name is the secondary match only when the bill has no GSTIN", () => {
  const matched = matchTallySupplierByGstin("", true, [ledger("Supplier A")], [], "supplier-a");
  assert.equal(matched.status, "MATCHED");
  assert.equal(matched.method, "TALLY_NAME");
  assert.equal(matched.tally_ledger_name, "Supplier A");
  assert.equal(matchTallySupplierByGstin("", true, [ledger("Supplier A")], []).status, "GSTIN_UNAVAILABLE");
  assert.equal(matchTallySupplierByGstin("", true, [ledger("Supplier A"), ledger("SUPPLIER-A")], [], "Supplier A").status, "AMBIGUOUS");
  assert.equal(matchTallySupplierByGstin("33AAABC1234D1Z5", false, [ledger("Supplier A")], []).status, "SNAPSHOT_UNAVAILABLE");
  assert.equal(matchTallySupplierByGstin("33AAABC1234D1Z5", true, [ledger("Supplier A")], []).status, "NOT_FOUND");
  assert.equal(matchTallySupplierByGstin("33AAABC1234D1Z5", true, [ledger("Supplier A", "SUNDRY CREDITORS", "33AAABC1234D1Z5"), ledger("Supplier B", "SUNDRY CREDITORS", "33AAABC1234D1Z5")], []).status, "AMBIGUOUS");
});

test("the scanned supplier name is checked after an exact Tally GSTIN match", () => {
  const result = matchTallySupplierByGstin("33AAABC1234D1Z5", true, [ledger("Supplier A", "SUNDRY CREDITORS", "33AAABC1234D1Z5")], [], "Different Supplier");
  assert.equal(result.status, "NAME_MISMATCH");
  assert.equal(result.method, "TALLY_GSTIN");
  assert.equal(result.tally_ledger_name, "Supplier A");
  assert.equal(result.name_match, false);
});

test("a supplied GSTIN conflict prevents automatic name-only matching", () => {
  const result = matchTallySupplierByGstin("33AAABC1234D1Z5", true, [ledger("Supplier A")], [], "Supplier A");
  assert.equal(result.status, "NOT_FOUND");
  assert.equal(result.tally_ledger_name, null);
});

test("manual supplier linking prefers a unique saved Tally mapping and avoids duplicate local suppliers", () => {
  const saved = supplier("s1", "Supplier A", "33AAABC1234D1Z5", "supplier a");
  const unlinkedDuplicate = supplier("s2", "Supplier A", null, null);
  assert.equal(findLinkedPurchaseFlowSupplier(ledger("SUPPLIER A"), [saved, unlinkedDuplicate])?.id, "s1");
  assert.equal(findLinkedPurchaseFlowSupplier(ledger("Supplier A"), [unlinkedDuplicate, supplier("s3", "Supplier A", null, null)]), null);
});

test("only active Sundry Creditors ledgers are supplier options", () => {
  assert.equal(isTallySupplierLedger(ledger("Supplier A")), true);
  assert.equal(isTallySupplierLedger(ledger("Buyer A", "SUNDRY DEBTORS")), false);
  assert.equal(isTallySupplierLedger({ ...ledger("Old supplier"), is_active: false }), false);
});

test("purchase confirmation requires a selected Tally supplier Ledger", () => {
  assert.notEqual(tallySupplierLedgerValidationError(null), null);
  assert.notEqual(tallySupplierLedgerValidationError("  "), null);
  assert.equal(tallySupplierLedgerValidationError("VIJAYA MARKETING"), null);
});