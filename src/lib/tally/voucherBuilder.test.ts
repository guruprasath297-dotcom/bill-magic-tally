import { strict as assert } from "node:assert";
import { test } from "node:test";
import { buildPurchaseVoucher, DEFAULT_LEDGERS } from "./voucherBuilder.ts";
import type { TallyPurchaseInput } from "./types.ts";

const purchase: TallyPurchaseInput = {
  companyId: "company-1",
  purchaseId: "purchase-1",
  invoiceNumber: "INV-1",
  invoiceDate: "2026-12-11",
  supplier: { name: "Supplier A", ledgerName: null, gstin: null },
  items: [{ name: "Tea", stockItemName: "Tea", unit: "PCS", quantity: 1, freeQuantity: 0, rate: 100, taxableAmount: 100 }],
  totals: { taxable: 100, cgst: 9, sgst: 9, igst: 0, cess: 0, roundOff: 0, grandTotal: 118 },
};

test("company ledger mapping changes the selected GST Ledger without changing the supplier", () => {
  const voucher = buildPurchaseVoucher(purchase, { [DEFAULT_LEDGERS.cgst]: "GST Input - Central" });
  assert.equal(voucher.ledgerEntries.find((entry) => entry.ledgerName === "GST Input - Central")?.amount, -9);
  assert.equal(voucher.ledgerEntries.some((entry) => entry.ledgerName === DEFAULT_LEDGERS.cgst), false);
  assert.equal(voucher.partyLedgerName, "Supplier A");
});