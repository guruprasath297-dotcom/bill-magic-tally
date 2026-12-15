import { strict as assert } from "node:assert";
import { test } from "node:test";
import { applyTallyStockUnitMappings, resolveTallySupplier, resolveTallyUnit } from "./load.ts";
import type { TallyPurchaseInput } from "./types.ts";

test("uses the product's Tally unit first, then the captured purchase-line unit", () => {
  assert.equal(resolveTallyUnit("PCS", "BOX"), "PCS");
  assert.equal(resolveTallyUnit(null, "BOX"), "BOX");
  assert.equal(resolveTallyUnit("  ", "BOX"), "BOX");
  assert.equal(resolveTallyUnit(null, null), null);
});

test("uses the verified company Tally unit for a cached Stock Item without changing purchase amounts", () => {
  const purchase = {
    companyId: "company-1",
    purchaseId: "purchase-1",
    invoiceNumber: "INV-1",
    invoiceDate: "2026-12-11",
    supplier: { name: "Supplier", ledgerName: null, gstin: null },
    items: [{ name: "Rice", stockItemName: "Rice", unit: "pcs", quantity: 2, freeQuantity: 0, rate: 30, taxableAmount: 60 }],
    totals: { taxable: 60, cgst: 0, sgst: 0, igst: 0, cess: 0, roundOff: 0, grandTotal: 60 },
  } satisfies TallyPurchaseInput;
  const adjusted = applyTallyStockUnitMappings(purchase, [{ name: "RICE", base_unit: "Pcs" }]);
  const item = adjusted.items[0];
  assert.equal(item?.unit, "Pcs");
  assert.equal(item?.quantity, 2);
  assert.equal(item?.taxableAmount, 60);
  assert.equal(adjusted.purchaseId, "purchase-1");
});

test("posts to the selected Tally supplier Ledger before any linked PurchaseFlow display name", () => {
  assert.deepEqual(
    resolveTallySupplier("VIJAYA MARKETING", null, { name: "Vijaya Local Name", gstin: "33AAABC1234D1Z5", tally_ledger_name: "Old Ledger" }),
    { name: "VIJAYA MARKETING", ledgerName: "VIJAYA MARKETING", gstin: "33AAABC1234D1Z5" },
  );
});