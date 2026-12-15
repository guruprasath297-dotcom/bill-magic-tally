import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { TallyPurchaseInput } from "./types";

export function resolveTallyUnit(productUnit: string | null, purchaseItemUnit: string | null) {
  const preferred = productUnit?.trim();
  const fallback = purchaseItemUnit?.trim();
  return preferred || fallback || null;
}

export function resolveTallySupplier(
  tallyLedgerName: string | null,
  tallyGstin: string | null,
  supplier: { name: string | null; gstin: string | null; tally_ledger_name: string | null } | null,
) {
  const selectedLedger = tallyLedgerName?.trim() || null;
  return {
    name: selectedLedger ?? supplier?.name ?? "",
    ledgerName: selectedLedger ?? supplier?.tally_ledger_name ?? null,
    gstin: tallyGstin ?? supplier?.gstin ?? null,
  };
}

export function applyTallyStockUnitMappings(
  purchase: TallyPurchaseInput,
  mappings: { name: string; base_unit: string | null }[],
): TallyPurchaseInput {
  const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  const units = new Map(mappings.flatMap((mapping) => {
    const unit = mapping.base_unit?.trim();
    return unit ? [[normalize(mapping.name), unit] as const] : [];
  }));
  return {
    ...purchase,
    items: purchase.items.map((item) => {
      const masterName = item.stockItemName || item.name;
      const tallyUnit = units.get(normalize(masterName));
      return tallyUnit ? { ...item, unit: tallyUnit } : item;
    }),
  };
}

/** Loads a purchase as Tally input. Always filtered by company to keep companies isolated. */
export async function loadPurchaseInput(sb: SupabaseClient<Database>, companyId: string, purchaseId: string): Promise<TallyPurchaseInput> {
  const { data: inv, error } = await sb.from("purchase_invoices")
    .select("id, company_id, invoice_number, invoice_date, tally_supplier_ledger_name, tally_supplier_gstin, taxable_amount, cgst, sgst, igst, cess, round_off, grand_total, suppliers(name, gstin, tally_ledger_name), purchase_items(raw_product_name, unit, quantity, free_quantity, rate, taxable_amount, products(name, unit, tally_stock_item_name))")
    .eq("id", purchaseId).eq("company_id", companyId).single();
  if (error || !inv) throw new Error("Purchase not found.");
  const s = inv.suppliers as { name: string; gstin: string | null; tally_ledger_name: string | null } | null;
  return {
    companyId: inv.company_id, purchaseId: inv.id,
    invoiceNumber: inv.invoice_number ?? "", invoiceDate: inv.invoice_date ?? "",
    supplier: resolveTallySupplier(inv.tally_supplier_ledger_name, inv.tally_supplier_gstin, s),
    items: (inv.purchase_items ?? []).map((it) => {
      const p = it.products as { name: string; unit: string | null; tally_stock_item_name: string | null } | null;
      return { name: p?.name ?? it.raw_product_name ?? "", stockItemName: p?.tally_stock_item_name ?? null, unit: resolveTallyUnit(p?.unit ?? null, it.unit ?? null),
        quantity: Number(it.quantity), freeQuantity: Number(it.free_quantity), rate: Number(it.rate), taxableAmount: Number(it.taxable_amount) };
    }),
    totals: { taxable: Number(inv.taxable_amount), cgst: Number(inv.cgst), sgst: Number(inv.sgst), igst: Number(inv.igst), cess: Number(inv.cess), roundOff: Number(inv.round_off), grandTotal: Number(inv.grand_total) },
  };
}
