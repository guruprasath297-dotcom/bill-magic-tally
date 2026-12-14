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

export type TallyImportSummary = {
  status: string | null;
  created: number;
  altered: number;
  errors: number;
  cancelled: number;
  exceptions: number;
  line_errors: string[];
  voucher_number: string | null;
  response_truncated?: boolean;
};

export type TallyImportResult = {
  ok: boolean;
  created: number;
  altered: number;
  errorCount: number;
  cancelled: number;
  exceptions: number;
  status: string | null;
  lineErrors: string[];
  errors: string[];
  voucherNumber: string | null;
  summary: TallyImportSummary;
};

export class TallyBridgeUnavailable extends Error {
  constructor() {
    super("Windows Tally Bridge is not connected.");
  }
}
