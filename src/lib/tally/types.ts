export type TallyMode = "JSON" | "JSONEX" | "XML";

export type TallyPurchaseInput = {
  companyId: string;
  purchaseId: string;
  invoiceNumber: string;
  invoiceDate: string; // YYYY-MM-DD
  supplier: { name: string; ledgerName: string | null; gstin: string | null };
  items: {
    name: string;
    stockItemName: string | null;
    unit: string | null;
    quantity: number;
    freeQuantity: number;
    rate: number;
    taxableAmount: number;
  }[];
  totals: { taxable: number; cgst: number; sgst: number; igst: number; cess: number; roundOff: number; grandTotal: number };
};

export type TallyLedgerEntry = { ledgerName: string; amount: number; isDeemedPositive: boolean };
export type TallyInventoryEntry = { stockItemName: string; billedQty: string; actualQty: string; rate: string; amount: number };

export type TallyVoucher = {
  voucherType: "Purchase";
  date: string; // YYYYMMDD
  referenceNumber: string;
  partyLedgerName: string;
  partyGstin: string | null;
  narration: string;
  remoteId: string; // idempotency key
  ledgerEntries: TallyLedgerEntry[];
  inventoryEntries: TallyInventoryEntry[];
};

export type TallyImportResult = { ok: boolean; created: number; altered: number; errors: string[]; voucherNumber: string | null };

export class TallyBridgeUnavailable extends Error {
  constructor() {
    super("Windows Tally Bridge is not connected.");
  }
}
