import type { TallyVoucher } from "./types";

/** TallyPrime JSON import envelope (plain JSON mode). */
export function toTallyJson(v: TallyVoucher, tallyCompany: string | null) {
  return {
    static_variables: [{ name: "svVchImportFormat", value: "jsonex" }, ...(tallyCompany ? [{ name: "svCurrentCompany", value: tallyCompany }] : [])],
    tallymessage: [{
      metadata: { type: "Voucher", remoteid: v.remoteId, vchtype: v.voucherType, action: "Create" },
      date: v.date,
      vouchertypename: v.voucherType,
      reference: v.referenceNumber,
      partyledgername: v.partyLedgerName,
      partygstin: v.partyGstin ?? undefined,
      narration: v.narration,
      isinvoice: true,
      ledgerentries: v.ledgerEntries.map((l) => ({ ledgername: l.ledgerName, isdeemedpositive: l.isDeemedPositive, amount: l.amount })),
      allinventoryentries: v.inventoryEntries.map((i) => ({
        stockitemname: i.stockItemName, isdeemedpositive: true, rate: i.rate, billedqty: i.billedQty, actualqty: i.actualQty, amount: i.amount,
      })),
    }],
  };
}
