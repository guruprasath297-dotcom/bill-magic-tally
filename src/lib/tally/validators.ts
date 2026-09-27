import type { TallyPurchaseInput, TallyVoucher } from "./types";

export function validatePurchaseInput(p: TallyPurchaseInput): string[] {
  const e: string[] = [];
  if (!p.invoiceNumber.trim()) e.push("Invoice number is missing.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.invoiceDate)) e.push("Invoice date is missing.");
  if (!p.supplier.name.trim()) e.push("Supplier is missing.");
  if (p.items.length === 0) e.push("The purchase has no items.");
  p.items.forEach((it, i) => {
    if (!it.name.trim()) e.push(`Item ${i + 1} has no product.`);
    if (it.quantity <= 0) e.push(`Item ${i + 1} has no quantity.`);
  });
  if (p.totals.grandTotal <= 0) e.push("Grand total must be above zero.");
  return e;
}

export function validateVoucher(v: TallyVoucher): string[] {
  const e: string[] = [];
  const sum = v.ledgerEntries.reduce((s, l) => s + l.amount, 0) + v.inventoryEntries.reduce((s, i) => s + i.amount, 0);
  if (Math.abs(sum) > 0.01) e.push(`Voucher does not balance (difference ${sum.toFixed(2)}).`);
  if (!v.partyLedgerName) e.push("Party ledger is missing.");
  return e;
}
