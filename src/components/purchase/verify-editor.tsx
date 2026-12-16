import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Plus, Save, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CreateProductDialog, ProductPicker, type ProductOpt } from "./product-picker";
import { LOW_CONFIDENCE, TOLERANCE, calculate } from "@/lib/invoice-checks";
import { formatINR } from "@/lib/company";
import { cn } from "@/lib/utils";
import { rankTallyMasterMatches } from "@/lib/tally/master-matching";
import { findLinkedPurchaseFlowSupplier, tallySupplierLedgerValidationError } from "@/lib/tally/supplier-matching";
import { missingTallyStockLineNumbers } from "@/lib/tally/master-actions";
import { TallyMasterPicker, type TallyMasterPickerOption } from "@/components/tally/tally-master-picker";
import { PurchaseMasterCreation } from "./purchase-master-creation";

type Field = { value: string | number | null; confidence: number };
export type TaxType = "CGST_SGST" | "IGST" | "NONE" | "UNKNOWN";
export type Row = {
  key: string; id?: string | undefined; product_id: string | null; product_name: string | null; raw_product_name: string | null;
  hsn: string | null; unit: string | null; quantity: number; free_quantity: number; rate: number; discount_amount: number; discount_percent: number;
  gst_percent: number; cgst_amount: number; sgst_amount: number; igst_amount: number; cess_amount: number; taxable_amount: number; total_amount: number;
  conf: Record<string, number>; match_status: string | null; tally_stock_item_name: string | null; previous_tally_stock_item_name: string | null;
};
export type Totals = Record<"subtotal" | "discount" | "taxable_amount" | "cgst" | "sgst" | "igst" | "cess" | "round_off" | "grand_total", number>;
export type Header = { supplier_id: string | null; tally_ledger_name: string | null; tally_supplier_gstin: string | null; stale_tally_ledger_name: string | null; invoice_number: string; invoice_date: string; due_date: string; tax_type: TaxType };
export type EditorInit = { companyId: string; purchaseId: string; header: Header; rows: Row[]; totals: Totals; headerConf: Record<string, number>; extracted: { supplier_name: string | null; gstin: string | null }; supplierHint: { supplier_id: string | null; name: string | null; method: string } | null };

const r2 = (n: number) => Math.round(n * 100) / 100;
const newKey = () => Math.random().toString(36).slice(2);

function recalc(r: Row, tax: TaxType): Row {
  const taxable = r2(r.quantity * r.rate - r.discount_amount);
  const gst = r2((taxable * r.gst_percent) / 100);
  const split = tax === "IGST" ? { igst_amount: gst, cgst_amount: 0, sgst_amount: 0 } : { igst_amount: 0, cgst_amount: r2(gst / 2), sgst_amount: r2(gst / 2) };
  return { ...r, ...split, taxable_amount: taxable, total_amount: r2(taxable + gst + r.cess_amount) };
}

function Verify({ show }: { show: boolean }) {
  return show ? <span className="ml-1 inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-destructive/10 px-1 text-[10px] font-medium text-destructive"><AlertTriangle className="h-3 w-3" />Verify</span> : null;
}

export function VerifyEditor({ init, suppliers, products, tallyStockItems, tallyLedgers, selectedTallyCompany, hasSelectedTallySnapshot, onSaved, onProductCreated }: {
  init: EditorInit; suppliers: { id: string; name: string; gstin: string | null; tally_ledger_name: string | null; phone?: string | null; email?: string | null; address?: string | null; state?: string | null }[]; products: ProductOpt[];
  tallyStockItems: TallyMasterPickerOption[]; tallyLedgers: TallyMasterPickerOption[];
  selectedTallyCompany: string | null; hasSelectedTallySnapshot: boolean;
  onSaved: () => void; onProductCreated: () => Promise<unknown>;
}) {
  const navigate = useNavigate();
  const [h, setH] = useState(init.header);
  const [supplierNameConflictReviewed, setSupplierNameConflictReviewed] = useState(false);
  const linkedSupplier = suppliers.find((supplier) => supplier.id === h.supplier_id) ?? null;
  const linkedSupplierDetails = linkedSupplier
    ? [linkedSupplier.address, linkedSupplier.phone, linkedSupplier.email, linkedSupplier.state].filter((value): value is string => !!value?.trim()).join(" · ")
    : "";
  const [rows, setRows] = useState(() => init.rows.map((r) => {
    const saved = tallyStockItems.find((master) => master.name === r.tally_stock_item_name)?.name ?? null;
    const exact = rankTallyMasterMatches(r.raw_product_name ?? r.product_name, tallyStockItems).exact?.name ?? null;
    const initialized = { ...r, tally_stock_item_name: saved ?? exact };
    return initialized.total_amount === 0 && initialized.quantity * initialized.rate > 0 ? recalc(initialized, init.header.tax_type) : initialized;
  }));
  const [totals, setTotals] = useState(init.totals);
  const [removed, setRemoved] = useState<string[]>([]);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [dupId, setDupId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const touch = (k: string) => setTouched((s) => new Set(s).add(k));
  const lowH = (k: string) => (init.headerConf[k] ?? 100) < LOW_CONFIDENCE && !touched.has(`h.${k}`);
  const lowR = (r: Row, k: string) => {
    const c = r.conf[k] ?? 100;
    const v = (r as unknown as Record<string, unknown>)[k];
    if (c === 0 && (v === 0 || v == null)) return false; // simply not printed on the bill
    return c < LOW_CONFIDENCE && !touched.has(`${r.key}.${k}`);
  };

  const setRow = (key: string, patch: Partial<Row>, field?: string, recompute = true) => {
    setDirty(true);
    if (field) touch(`${key}.${field}`);
    setRows((rs) => rs.map((r) => (r.key === key ? (recompute ? recalc({ ...r, ...patch }, h.tax_type) : { ...r, ...patch }) : r)));
  };

  const check = useMemo(() => calculate(rows, totals), [rows, totals]);
  const diff = r2(totals.grand_total - check.calculated.grand_total);

  async function save(silent = false) {
    const upd = await supabase.from("purchase_invoices").update({
      supplier_id: h.supplier_id,
      tally_supplier_ledger_name: h.tally_ledger_name,
      tally_supplier_gstin: h.tally_supplier_gstin,
      invoice_number: h.invoice_number.trim() || null, invoice_date: h.invoice_date || null, due_date: h.due_date || null,
      ...totals, status: "PENDING_REVIEW",
    }).eq("id", init.purchaseId);
    if (upd.error) throw upd.error;
    const selectedSupplier = suppliers.find((supplier) => supplier.id === h.supplier_id);
    if (selectedSupplier && selectedSupplier.tally_ledger_name !== h.tally_ledger_name) {
      const { error } = await supabase.from("suppliers").update({ tally_ledger_name: h.tally_ledger_name })
        .eq("id", selectedSupplier.id).eq("company_id", init.companyId);
      if (error) throw error;
    }
    if (removed.length) {
      const d = await supabase.from("purchase_items").delete().in("id", removed);
      if (d.error) throw d.error;
    }
    for (const [i, r] of rows.entries()) {
      const rec = {
        purchase_id: init.purchaseId, line_number: i + 1, product_id: r.product_id, raw_product_name: r.raw_product_name, hsn: r.hsn, unit: r.unit,
        quantity: r.quantity, free_quantity: r.free_quantity, rate: r.rate, discount_amount: r.discount_amount, discount_percent: r.discount_percent,
        gst_percent: r.gst_percent, cgst_amount: r.cgst_amount, sgst_amount: r.sgst_amount, igst_amount: r.igst_amount, cess_amount: r.cess_amount,
        taxable_amount: r.taxable_amount, total_amount: r.total_amount, manually_verified: true, match_status: r.product_id ? "MATCHED" : "UNMATCHED",
      };
      const res = r.id ? await supabase.from("purchase_items").update(rec).eq("id", r.id) : await supabase.from("purchase_items").insert(rec).select("id").single();
      if (res.error) throw res.error;
      if (!r.id && "data" in res && res.data) r.id = (res.data as { id: string }).id;
    }
    const productMappings = new Map(rows.flatMap((row) => row.product_id ? [[row.product_id, row.tally_stock_item_name] as const] : []));
    for (const [productId, tallyName] of productMappings) {
      const product = products.find((candidate) => candidate.id === productId);
      if (product && product.tally_stock_item_name !== tallyName) {
        const { error } = await supabase.from("products").update({ tally_stock_item_name: tallyName })
          .eq("id", productId).eq("company_id", init.companyId);
        if (error) throw error;
      }
    }
    if (dirty) await supabase.from("audit_logs").insert({ company_id: init.companyId, action: "PURCHASE_EDITED", entity_type: "purchase", entity_id: init.purchaseId, metadata: { items: rows.length, removed: removed.length } });
    setRemoved([]); setDirty(false);
    if (!silent) toast.success("Changes saved.");
  }

  function validate(): string | null {
    const supplierLedgerError = tallySupplierLedgerValidationError(h.tally_ledger_name);
    if (supplierLedgerError) return supplierLedgerError;
    if (init.supplierHint?.method === "NAME_MISMATCH" && !supplierNameConflictReviewed) return "The bill supplier name differs from the Tally Ledger name. Check and select the correct Ledger before confirming.";
    if (!h.invoice_number.trim()) return "Enter the invoice number.";
    if (!h.invoice_date) return "Enter the invoice date.";
    if (!rows.length) return "Add at least one item.";
    const bad = rows.findIndex((r) => !r.product_id);
    if (bad >= 0) return `Line ${bad + 1}: choose a product.`;
    const missingTallyLines = missingTallyStockLineNumbers(rows);
    if (missingTallyLines.length) return `Line ${missingTallyLines[0]}: select an existing Tally Stock Item or wait for its approved creation to be verified.`;
    const q = rows.findIndex((r) => r.quantity <= 0 || r.rate <= 0);
    if (q >= 0) return `Line ${q + 1}: quantity and rate must be above zero.`;
    if (totals.grand_total <= 0) return "Enter the invoice grand total.";
    return null;
  }

  async function confirm(allowDuplicate: boolean) {
    const err = validate();
    if (err) { toast.error(err); return; }
    setBusy(true);
    try {
      await save(true);
      const { error } = await supabase.rpc("confirm_purchase", { _purchase: init.purchaseId, _allow_duplicate: allowDuplicate });
      if (error) {
        const m = error.message.match(/DUPLICATE:([0-9a-f-]{36})/);
        if (m) { setDupId(m[1]!); return; }
        throw error;
      }
      setDupId(null);
      toast.success("Purchase confirmed and stock updated.");
      onSaved();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  const num = (v: number, on: (n: number) => void, cls = "w-20") => (
    <Input type="number" inputMode="decimal" step="any" value={Number.isFinite(v) ? v : 0} onChange={(e) => on(e.target.value === "" ? 0 : Number(e.target.value))} className={cn("h-8 px-2 text-right tabular-nums", cls)} />
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <Label className="flex items-center">Supplier · Tally Sundry Creditors <Verify show={lowH("supplier_name") && !h.tally_ledger_name} /></Label>
          <div className="mt-1">
            <TallyMasterPicker
              companyId={init.companyId} masterType="LEDGER" parentGroup="SUNDRY CREDITORS"
              selectedCompanyName={selectedTallyCompany} hasSelectedCompanySnapshot={hasSelectedTallySnapshot}
              options={tallyLedgers} selectedName={h.tally_ledger_name}
              placeholder="Select existing Tally supplier" searchPlaceholder="Search Tally supplier Ledgers…"
              onSelect={(name, option) => {
                const linkedSupplier = option ? findLinkedPurchaseFlowSupplier(option, suppliers) : null;
                setSupplierNameConflictReviewed(true);
                setH({
                  ...h,
                  supplier_id: linkedSupplier?.id ?? null,
                  tally_ledger_name: name,
                  tally_supplier_gstin: option?.gstin ?? null,
                  stale_tally_ledger_name: null,
                });
                setDirty(true);
              }}
            />
          </div>
          {init.supplierHint?.method === "NAME_MISMATCH" && h.tally_ledger_name && (
            <Alert variant="destructive" className="mt-2">
              <AlertTitle>Supplier name needs review</AlertTitle>
              <AlertDescription>The bill says “{init.extracted.supplier_name ?? "not visible"}”, but Tally’s GSTIN match is “{h.tally_ledger_name}”. Select the correct Ledger to confirm the name difference.</AlertDescription>
            </Alert>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            On bill: {init.extracted.supplier_name ?? "not visible"}{init.extracted.gstin ? ` · GSTIN ${init.extracted.gstin}` : ""}
          </p>
          {init.supplierHint?.method === "TALLY_NAME" && h.tally_ledger_name && (
            <Alert className="mt-2">
              <AlertTitle>Supplier selected by exact name</AlertTitle>
              <AlertDescription>The bill GSTIN was not available, so this unique Tally Ledger was matched by name. Verify its GSTIN before confirming.</AlertDescription>
            </Alert>
          )}
          {!h.tally_ledger_name && !["MATCHED", "TALLY_GSTIN", "TALLY_NAME"].includes(init.supplierHint?.method ?? "") && (
            <Alert variant={init.supplierHint?.method === "LOOKUP_FAILED" ? "destructive" : "default"} className="mt-2">
              <AlertTitle>{init.supplierHint?.method === "LOOKUP_FAILED" ? "Could not verify the supplier Ledger" : "Choose an existing Tally supplier Ledger"}</AlertTitle>
              <AlertDescription>
                {init.supplierHint?.method === "LOOKUP_FAILED"
                  ? "Tally supplier data could not be checked. Retry after the master list is available."
                  : init.supplierHint?.method === "AMBIGUOUS"
                    ? "More than one Tally supplier matched this GSTIN. Select the correct Ledger manually."
                    : init.supplierHint?.method === "NOT_FOUND"
                      ? init.extracted.gstin
                        ? "Supplier ledger not found for the bill GSTIN. Select an existing Tally Ledger or review and approve a new one below."
                        : "Supplier ledger not found by exact name. Search existing Tally Ledgers or review and approve a new one below."
                      : init.supplierHint?.method === "GSTIN_UNAVAILABLE"
                        ? "The bill GSTIN was not readable enough to match automatically. Search existing Ledgers by name, or review and approve a new one below."
                        : "A verified snapshot for the selected Tally company is required before matching suppliers."}
              </AlertDescription>
            </Alert>
          )}
          {!h.tally_ledger_name && hasSelectedTallySnapshot && init.supplierHint?.method !== "LOOKUP_FAILED" && (
            <div className="mt-2">
              <PurchaseMasterCreation
                companyId={init.companyId} purchaseId={init.purchaseId} masterType="LEDGER"
                initialName={init.extracted.supplier_name ?? ""} initialGstin={init.extracted.gstin}
                onCreated={(master) => {
                  setH({ ...h, supplier_id: null, tally_ledger_name: master.master_name ?? master.name, tally_supplier_gstin: master.gstin ?? null, stale_tally_ledger_name: null });
                  setDirty(true);
                }}
              />
            </div>
          )}
          {h.stale_tally_ledger_name && <p className="mt-1 text-xs text-destructive">Previous Ledger “{h.stale_tally_ledger_name}” is no longer active under Sundry Creditors. Choose a current Tally supplier.</p>}
          {linkedSupplierDetails && <p className="mt-1 text-xs text-muted-foreground">Linked PurchaseFlow details: {linkedSupplierDetails}</p>}
        </div>
        <div>
          <Label>Tally Ledger GSTIN</Label>
          <Input className="mt-1" readOnly value={h.tally_supplier_gstin ?? ""} placeholder="Not listed on Tally Ledger" />
          {linkedSupplier?.gstin && <p className="mt-1 text-xs text-muted-foreground">Linked PurchaseFlow supplier GSTIN: {linkedSupplier.gstin}</p>}
        </div>
        <div>
          <Label>Tax type</Label>
          <Select value={h.tax_type} onValueChange={(v) => { const t = v as TaxType; setH({ ...h, tax_type: t }); setRows((rs) => rs.map((r) => recalc(r, t))); setDirty(true); }}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="CGST_SGST">CGST + SGST</SelectItem><SelectItem value="IGST">IGST</SelectItem><SelectItem value="NONE">No GST</SelectItem><SelectItem value="UNKNOWN">Unknown</SelectItem></SelectContent>
          </Select>
        </div>
        <div>
          <Label className="flex items-center">Invoice number <Verify show={lowH("invoice_number")} /></Label>
          <Input className="mt-1" value={h.invoice_number} onChange={(e) => { setH({ ...h, invoice_number: e.target.value }); touch("h.invoice_number"); setDirty(true); }} />
        </div>
        <div>
          <Label className="flex items-center">Invoice date <Verify show={lowH("invoice_date")} /></Label>
          <Input className="mt-1" type="date" value={h.invoice_date} onChange={(e) => { setH({ ...h, invoice_date: e.target.value }); touch("h.invoice_date"); setDirty(true); }} />
        </div>
        <div>
          <Label className="flex items-center">Due date <Verify show={lowH("due_date")} /></Label>
          <Input className="mt-1" type="date" value={h.due_date} onChange={(e) => { setH({ ...h, due_date: e.target.value }); touch("h.due_date"); setDirty(true); }} />
        </div>
      </section>

      {/* Items */}
      <section className="rounded-lg border bg-card">
        <div className="flex items-center justify-between border-b p-3">
          <h2 className="font-semibold">Items</h2>
          <Button type="button" size="sm" variant="outline" onClick={() => { setDirty(true); setRows((rs) => [...rs, recalc({ key: newKey(), product_id: null, product_name: null, raw_product_name: null, hsn: null, unit: null, quantity: 1, free_quantity: 0, rate: 0, discount_amount: 0, discount_percent: 0, gst_percent: 0, cgst_amount: 0, sgst_amount: 0, igst_amount: 0, cess_amount: 0, taxable_amount: 0, total_amount: 0, conf: {}, match_status: null, tally_stock_item_name: null, previous_tally_stock_item_name: null }, h.tax_type)]); }}>
            <Plus className="h-4 w-4" /> Add Item
          </Button>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead className="min-w-64">Product</TableHead><TableHead>Qty</TableHead><TableHead>Free</TableHead><TableHead>Unit</TableHead>
              <TableHead>Rate</TableHead><TableHead>Discount</TableHead><TableHead>GST %</TableHead><TableHead>Amount</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r, i) => {
                const calcTotal = r2(r.taxable_amount + r.cgst_amount + r.sgst_amount + r.igst_amount + r.cess_amount);
                return (
                  <TableRow key={r.key} className="align-top">
                    <TableCell>
                      <div className="text-xs text-muted-foreground">#{i + 1} {r.raw_product_name ? `On bill: ${r.raw_product_name}` : ""} <Verify show={lowR(r, "raw_product_name")} /></div>
                      {r.product_id ? (
                        <div className="font-medium">{r.product_name}{r.match_status === "NEEDS_VERIFICATION" && <span className="ml-1 text-xs font-normal text-destructive">Product match requires verification.</span>}</div>
                      ) : <div className="text-sm text-destructive">No product selected</div>}
                      <div className="mt-1 flex flex-wrap gap-1">
                        <ProductPicker products={products} label={r.product_id ? "Replace" : "Match"} initialSearch={r.raw_product_name ?? ""} onPick={(p) => {
                          const existing = tallyStockItems.find((master) => master.name === p.tally_stock_item_name)?.name ?? null;
                          const exact = rankTallyMasterMatches(r.raw_product_name ?? p.name, tallyStockItems).exact?.name ?? null;
                          setRow(r.key, { product_id: p.id, product_name: p.name, unit: r.unit ?? p.unit, match_status: "MATCHED", tally_stock_item_name: existing ?? exact, previous_tally_stock_item_name: null }, "raw_product_name", false);
                        }} />
                        <CreateProductDialog
                          initial={{ name: r.raw_product_name ?? "", unit: r.unit ?? "", hsn: r.hsn ?? "", gst_percent: r.gst_percent, purchase_rate: r.rate }}
                          onCreate={async (np) => {
                            const { data, error } = await supabase.from("products").insert({ company_id: init.companyId, name: np.name.trim(), unit: np.unit || null, hsn: np.hsn || null, gst_percent: np.gst_percent, purchase_rate: np.purchase_rate }).select("id, name").single();
                            if (error) { toast.error(error.message); throw error; }
                            await onProductCreated();
                            const exact = rankTallyMasterMatches(np.name, tallyStockItems).exact?.name ?? null;
                            setRow(r.key, { product_id: data.id, product_name: data.name, match_status: "MATCHED", tally_stock_item_name: exact, previous_tally_stock_item_name: null }, "raw_product_name", false);
                            toast.success("Product created.");
                          }}
                        />
                      </div>
                      <div className="mt-2 space-y-1">
                        <Label className="text-xs">Tally Stock Item</Label>
                        <TallyMasterPicker companyId={init.companyId} masterType="STOCK_ITEM" selectedCompanyName={selectedTallyCompany} hasSelectedCompanySnapshot={hasSelectedTallySnapshot} options={tallyStockItems} selectedName={r.tally_stock_item_name} placeholder="Select Tally Stock Item" searchPlaceholder="Search Tally Stock Items…" onSelect={(name) => setRow(r.key, { tally_stock_item_name: name, previous_tally_stock_item_name: null }, "tally_stock_item_name", false)} />
                        {r.previous_tally_stock_item_name && <p className="text-xs text-destructive">Previous mapping “{r.previous_tally_stock_item_name}” is no longer active in Tally. Choose a current Stock Item.</p>}
                        {(() => {
                          const match = rankTallyMasterMatches(r.raw_product_name ?? r.product_name, tallyStockItems, 1).suggestions[0];
                          return match && match.master.name !== r.tally_stock_item_name ? (
                            <Button type="button" variant="ghost" size="sm" className="h-auto whitespace-normal px-0 py-1 text-left text-xs text-primary" onClick={() => setRow(r.key, { tally_stock_item_name: match.master.name, previous_tally_stock_item_name: null }, "tally_stock_item_name", false)}>
                              Use suggestion: {match.master.name} · {Math.round(match.score * 100)}%
                            </Button>
                          ) : null;
                        })()}
                        {!r.tally_stock_item_name && hasSelectedTallySnapshot && (
                          <div className="mt-2 space-y-2">
                            <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">Stock item not found yet.</span> Search the full Tally list first; if it is missing, review and approve creation here.</p>
                            <PurchaseMasterCreation
                              key={`${r.key}-${r.raw_product_name ?? r.product_name ?? "item"}`}
                              companyId={init.companyId} purchaseId={init.purchaseId} masterType="STOCK_ITEM"
                              initialName={r.raw_product_name ?? r.product_name ?? ""} initialUnit={r.unit} initialHsn={r.hsn}
                              onCreated={(master) => setRow(r.key, {
                                tally_stock_item_name: master.master_name ?? master.name,
                                unit: master.unit ?? r.unit,
                                previous_tally_stock_item_name: null,
                              }, "tally_stock_item_name", false)}
                            />
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>{num(r.quantity, (n) => setRow(r.key, { quantity: n }, "quantity"))}<Verify show={lowR(r, "quantity")} /></TableCell>
                    <TableCell>{num(r.free_quantity, (n) => setRow(r.key, { free_quantity: n }, "free_quantity", false), "w-16")}<Verify show={lowR(r, "free_quantity")} /></TableCell>
                    <TableCell><Input value={r.unit ?? ""} onChange={(e) => setRow(r.key, { unit: e.target.value || null }, "unit", false)} className="h-8 w-16 px-2" /><Verify show={lowR(r, "unit")} /></TableCell>
                    <TableCell>{num(r.rate, (n) => setRow(r.key, { rate: n }, "rate"), "w-24")}<Verify show={lowR(r, "rate")} /></TableCell>
                    <TableCell>{num(r.discount_amount, (n) => setRow(r.key, { discount_amount: n, discount_percent: 0 }, "discount_amount"))}<Verify show={lowR(r, "discount_amount") && lowR(r, "discount_percent")} /></TableCell>
                    <TableCell>{num(r.gst_percent, (n) => setRow(r.key, { gst_percent: n }, "gst_percent"), "w-16")}<Verify show={lowR(r, "gst_percent")} /></TableCell>
                    <TableCell>
                      {num(r.total_amount, (n) => setRow(r.key, { total_amount: n }, "total_amount", false), "w-28")}<Verify show={lowR(r, "total_amount")} />
                      {Math.abs(calcTotal - r.total_amount) > TOLERANCE && <div className="text-[11px] text-destructive">Calc: {formatINR(calcTotal)}</div>}
                      <div className="text-[11px] text-muted-foreground">Taxable {formatINR(r.taxable_amount)}</div>
                    </TableCell>
                    <TableCell>
                      <Button type="button" size="icon" variant="ghost" aria-label="Remove item" onClick={() => { setDirty(true); if (r.id) setRemoved((x) => [...x, r.id!]); setRows((rs) => rs.filter((x) => x.key !== r.key)); }}><Trash2 className="h-4 w-4" /></Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!rows.length && <TableRow><TableCell colSpan={9} className="py-6 text-center text-sm text-muted-foreground">No items. Use “Add Item”.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </section>

      {/* Totals */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          {Math.abs(diff) > TOLERANCE && (
            <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Invoice total does not match calculated total.</AlertTitle><AlertDescription>Difference of {formatINR(diff)}. Check the items and totals against the bill.</AlertDescription></Alert>
          )}
          {check.issues.length > 0 && (
            <Alert><AlertTriangle className="h-4 w-4" /><AlertTitle>Calculation differences</AlertTitle><AlertDescription><ul className="list-disc pl-4">{check.issues.map((x, k) => <li key={k}><b>{x.scope}:</b> {x.message}</li>)}</ul></AlertDescription></Alert>
          )}
        </div>
        <div className="grid gap-2 rounded-lg border bg-card p-4 text-sm">
          {([["Subtotal", "subtotal"], ["Discount", "discount"], ["Taxable Amount", "taxable_amount"], ["CGST", "cgst"], ["SGST", "sgst"], ["IGST", "igst"], ["Cess", "cess"], ["Round Off", "round_off"], ["Grand Total (invoice)", "grand_total"]] as const).map(([label, k]) => (
            <div key={k} className={cn("flex items-center justify-between gap-3", k === "grand_total" && "border-t pt-2 font-semibold")}>
              <span className="flex items-center">{label}<Verify show={(init.headerConf[`t.${k}`] ?? 100) < LOW_CONFIDENCE && !touched.has(`t.${k}`) && totals[k] !== 0} /></span>
              {num(totals[k], (n) => { setTotals({ ...totals, [k]: n }); touch(`t.${k}`); setDirty(true); }, "w-32")}
            </div>
          ))}
          <div className="mt-2 grid gap-1 rounded-md bg-muted/50 p-3">
            <div className="flex justify-between"><span>System calculated total</span><span className="tabular-nums">{formatINR(check.calculated.grand_total)}</span></div>
            <div className="flex justify-between"><span>Invoice total</span><span className="tabular-nums">{formatINR(totals.grand_total)}</span></div>
            <div className={cn("flex justify-between font-semibold", Math.abs(diff) > TOLERANCE ? "text-destructive" : "text-primary")}><span>Difference</span><span className="tabular-nums">{formatINR(diff)}</span></div>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await save(); onSaved(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}><Save className="h-4 w-4" /> Save changes</Button>
        <Button disabled={busy} onClick={() => confirm(false)} className="font-semibold tracking-wide"><CheckCircle2 className="h-4 w-4" /> CONFIRM PURCHASE</Button>
      </div>

      <AlertDialog open={!!dupId} onOpenChange={(o) => !o && setDupId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Possible duplicate purchase</AlertDialogTitle>
            <AlertDialogDescription>A purchase from this supplier with the same invoice number, or the same date and total, already exists.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { const id = dupId!; setDupId(null); navigate({ to: "/purchases/$purchaseId", params: { purchaseId: id } }); }}>View Existing</Button>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirm(true)}>Continue Anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"><span>Values marked</span><Badge variant="outline" className="px-1 text-[10px] text-destructive">⚠ Verify</Badge><span>were read with low confidence. Editing a value clears its mark.</span><Link to="/purchases" className="underline">Back to purchases</Link></div>
    </div>
  );
}
