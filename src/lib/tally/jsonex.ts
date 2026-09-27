import type { TallyVoucher } from "./types";

/** TallyPrime JSONEx envelope — richer structure with request header, used by default. */
export function toTallyJsonEx(v: TallyVoucher, tallyCompany: string | null) {
  return {
    header: { version: 1, tallyrequest: "Import", type: "Data", id: "Vouchers" },
    body: {
      desc: { staticvariables: { svCurrentCompany: tallyCompany ?? undefined, svVchImportFormat: "jsonex" } },
      data: {
        tallymessage: [{
          voucher: {
            remoteid: v.remoteId,
            vchtype: v.voucherType,
            action: "Create",
            date: v.date,
            vouchertypename: v.voucherType,
            reference: v.referenceNumber,
            partyledgername: v.partyLedgerName,
            partygstin: v.partyGstin ?? undefined,
            narration: v.narration,
            isinvoice: "Yes",
            "ledgerentries.list": v.ledgerEntries.map((l) => ({ ledgername: l.ledgerName, isdeemedpositive: l.isDeemedPositive ? "Yes" : "No", amount: l.amount.toFixed(2) })),
            "allinventoryentries.list": v.inventoryEntries.map((i) => ({
              stockitemname: i.stockItemName, isdeemedpositive: "Yes", rate: i.rate, billedqty: i.billedQty, actualqty: i.actualQty, amount: i.amount.toFixed(2),
            })),
          },
        }],
      },
    },
  };
}
