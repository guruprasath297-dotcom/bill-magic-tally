import type { TallyPurchaseInput, TallyVoucher } from "./types";

export const idempotencyKey = (companyId: string, purchaseId: string) => `${companyId}:${purchaseId}`;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Default ledger aliases; company mappings are applied when the voucher is built. */
export const DEFAULT_LEDGERS = { purchase: "Purchase", cgst: "Input CGST", sgst: "Input SGST", igst: "Input IGST", cess: "Input Cess", roundOff: "Round Off" };

/**
 * Tally sign convention: debit = negative amount with isDeemedPositive=true,
 * credit = positive amount with isDeemedPositive=false.
 */
export function buildPurchaseVoucher(p: TallyPurchaseInput, ledgerMappings: Record<string, string> = {}): TallyVoucher {
  const mappedLedger = (defaultName: string) => ledgerMappings[defaultName]?.trim() || defaultName;
  const party = p.supplier.ledgerName || p.supplier.name;
  const inventoryEntries = p.items.map((it) => {
    const unit = it.unit ? ` ${it.unit}` : "";
    const actual = it.quantity + it.freeQuantity;
    return {
      stockItemName: it.stockItemName || it.name,
      billedQty: `${it.quantity}${unit}`,
      actualQty: `${actual}${unit}`,
      rate: `${it.rate}${it.unit ? `/${it.unit}` : ""}`,
      amount: -r2(it.taxableAmount),
    };
  });
  const itemTotal = inventoryEntries.reduce((s, i) => s - i.amount, 0);
  const ledgerEntries = [{ ledgerName: party, amount: r2(p.totals.grandTotal), isDeemedPositive: false }];
  const tax = (name: string, amt: number) => { if (amt) ledgerEntries.push({ ledgerName: name, amount: -r2(amt), isDeemedPositive: true }); };
  tax(mappedLedger(DEFAULT_LEDGERS.cgst), p.totals.cgst);
  tax(mappedLedger(DEFAULT_LEDGERS.sgst), p.totals.sgst);
  tax(mappedLedger(DEFAULT_LEDGERS.igst), p.totals.igst);
  tax(mappedLedger(DEFAULT_LEDGERS.cess), p.totals.cess);
  // Anything left (bill-level discount, round off) goes to round off so the voucher balances.
  const rest = r2(p.totals.grandTotal - itemTotal - p.totals.cgst - p.totals.sgst - p.totals.igst - p.totals.cess);
  if (Math.abs(rest) >= 0.01) ledgerEntries.push({ ledgerName: mappedLedger(DEFAULT_LEDGERS.roundOff), amount: -rest, isDeemedPositive: rest > 0 });

  return {
    voucherType: "Purchase",
    date: p.invoiceDate.replace(/-/g, ""),
    referenceNumber: p.invoiceNumber,
    partyLedgerName: party,
    partyGstin: p.supplier.gstin,
    narration: `Purchase bill ${p.invoiceNumber}`,
    remoteId: idempotencyKey(p.companyId, p.purchaseId),
    ledgerEntries,
    inventoryEntries,
  };
}
