export type TallySupplierLedger = {
  name: string;
  parent_group?: string | null;
  gstin?: string | null;
  is_active?: boolean;
};

export type SupplierIdentity = {
  id: string;
  name: string;
  gstin: string | null;
  tally_ledger_name: string | null;
};

export type TallySupplierMatch = {
  status: "MATCHED" | "NAME_MISMATCH" | "NOT_FOUND" | "AMBIGUOUS" | "GSTIN_UNAVAILABLE" | "SNAPSHOT_UNAVAILABLE" | "LOOKUP_FAILED";
  method: "TALLY_GSTIN" | "TALLY_NAME" | "NONE";
  supplier_id: string | null;
  name: string | null;
  tally_ledger_name: string | null;
  tally_supplier_gstin: string | null;
  name_match?: boolean | null;
};

export const TALLY_SUPPLIER_LEDGER_REQUIRED = "Select an existing Tally supplier Ledger under Sundry Creditors.";

export function tallySupplierLedgerValidationError(ledgerName: string | null | undefined) {
  return ledgerName?.trim() ? null : TALLY_SUPPLIER_LEDGER_REQUIRED;
}

const normalizedName = (value: string | null | undefined) =>
  value?.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase() ?? "";

const normalizedSupplierName = (value: string | null | undefined) =>
  value?.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim() ?? "";

export function normalizeGstin(value: string | null | undefined) {
  return value?.toUpperCase().replace(/\s/g, "") ?? "";
}

export function isTallySupplierLedger(ledger: TallySupplierLedger) {
  return ledger.is_active !== false && normalizedName(ledger.parent_group) === "sundry creditors";
}

export function findLinkedPurchaseFlowSupplier(
  ledger: TallySupplierLedger,
  suppliers: readonly SupplierIdentity[],
): SupplierIdentity | null {
  const ledgerName = normalizedName(ledger.name);
  const mapped = suppliers.filter((supplier) => normalizedName(supplier.tally_ledger_name) === ledgerName);
  if (mapped.length === 1) return mapped[0] ?? null;
  if (mapped.length > 1) return null;

  const ledgerGstin = normalizeGstin(ledger.gstin);
  if (ledgerGstin) {
    const gstinMatches = suppliers.filter((supplier) =>
      normalizeGstin(supplier.gstin) === ledgerGstin &&
      (!supplier.tally_ledger_name || normalizedName(supplier.tally_ledger_name) === ledgerName),
    );
    if (gstinMatches.length === 1) return gstinMatches[0] ?? null;
    if (gstinMatches.length > 1) return null;
  }

  const exactNames = suppliers.filter((supplier) =>
    normalizedName(supplier.name) === ledgerName &&
    (!supplier.tally_ledger_name || normalizedName(supplier.tally_ledger_name) === ledgerName) &&
    (!ledgerGstin || !normalizeGstin(supplier.gstin) || normalizeGstin(supplier.gstin) === ledgerGstin),
  );
  return exactNames.length === 1 ? exactNames[0] ?? null : null;
}

export function matchTallySupplierByGstin(
  gstin: string | null | undefined,
  hasCurrentSnapshot: boolean,
  ledgers: readonly TallySupplierLedger[],
  suppliers: readonly SupplierIdentity[],
  supplierName?: string | null,
): TallySupplierMatch {
  const normalizedGstin = normalizeGstin(gstin);
  if (!hasCurrentSnapshot) {
    return { status: "SNAPSHOT_UNAVAILABLE", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
  }
  if (!normalizedGstin) {
    const normalizedName = normalizedSupplierName(supplierName);
    if (!normalizedName) return { status: "GSTIN_UNAVAILABLE", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
    const nameMatches = ledgers.filter((ledger) => isTallySupplierLedger(ledger) && normalizedSupplierName(ledger.name) === normalizedName);
    if (nameMatches.length > 1) return { status: "AMBIGUOUS", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
    const namedLedger = nameMatches[0];
    if (!namedLedger) return { status: "NOT_FOUND", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
    const linkedSupplier = findLinkedPurchaseFlowSupplier(namedLedger, suppliers);
    return {
      status: "MATCHED", method: "TALLY_NAME", supplier_id: linkedSupplier?.id ?? null,
      name: namedLedger.name, tally_ledger_name: namedLedger.name,
      tally_supplier_gstin: namedLedger.gstin ? normalizeGstin(namedLedger.gstin) : null, name_match: true,
    };
  }

  const creditors = ledgers.filter(isTallySupplierLedger);
  const directMatches = creditors.filter((ledger) => normalizeGstin(ledger.gstin) === normalizedGstin);
  const candidates = new Map<string, TallySupplierLedger>();
  for (const ledger of directMatches) candidates.set(ledger.name, ledger);

  if (candidates.size > 1) {
    return { status: "AMBIGUOUS", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
  }
  const ledger = [...candidates.values()][0];
  if (!ledger) {
    return { status: "NOT_FOUND", method: "NONE", supplier_id: null, name: null, tally_ledger_name: null, tally_supplier_gstin: null };
  }

  const nameMatch = supplierName?.trim() ? normalizedSupplierName(supplierName) === normalizedSupplierName(ledger.name) : null;

  const linkedSuppliers = suppliers.filter((supplier) =>
    normalizedName(supplier.tally_ledger_name) === normalizedName(ledger.name) &&
    (!normalizeGstin(supplier.gstin) || normalizeGstin(supplier.gstin) === normalizedGstin),
  );
  return {
    status: nameMatch === false ? "NAME_MISMATCH" : "MATCHED",
    method: "TALLY_GSTIN",
    supplier_id: linkedSuppliers.length === 1 ? linkedSuppliers[0]?.id ?? null : null,
    name: ledger.name,
    tally_ledger_name: ledger.name,
    tally_supplier_gstin: ledger.gstin ? normalizeGstin(ledger.gstin) : null,
    name_match: nameMatch,
  };
}