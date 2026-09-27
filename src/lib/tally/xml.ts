import type { TallyVoucher } from "./types";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const yn = (b: boolean) => (b ? "Yes" : "No");

/** Classic Tally XML import envelope (fallback mode). */
export function toTallyXml(v: TallyVoucher, tallyCompany: string | null) {
  const ledgers = v.ledgerEntries.map((l) =>
    `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l.ledgerName)}</LEDGERNAME><ISDEEMEDPOSITIVE>${yn(l.isDeemedPositive)}</ISDEEMEDPOSITIVE><AMOUNT>${l.amount.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`).join("");
  const inv = v.inventoryEntries.map((i) =>
    `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${esc(i.stockItemName)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><RATE>${esc(i.rate)}</RATE><AMOUNT>${i.amount.toFixed(2)}</AMOUNT><ACTUALQTY>${esc(i.actualQty)}</ACTUALQTY><BILLEDQTY>${esc(i.billedQty)}</BILLEDQTY></ALLINVENTORYENTRIES.LIST>`).join("");
  return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>${tallyCompany ? `<STATICVARIABLES><SVCURRENTCOMPANY>${esc(tallyCompany)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ""}</REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="${esc(v.remoteId)}" VCHTYPE="${v.voucherType}" ACTION="Create"><DATE>${v.date}</DATE><VOUCHERTYPENAME>${v.voucherType}</VOUCHERTYPENAME><REFERENCE>${esc(v.referenceNumber)}</REFERENCE><PARTYLEDGERNAME>${esc(v.partyLedgerName)}</PARTYLEDGERNAME>${v.partyGstin ? `<PARTYGSTIN>${esc(v.partyGstin)}</PARTYGSTIN>` : ""}<NARRATION>${esc(v.narration)}</NARRATION><ISINVOICE>Yes</ISINVOICE>${ledgers}${inv}</VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}
