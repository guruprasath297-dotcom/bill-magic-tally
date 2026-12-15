import { supabase } from "@/integrations/supabase/client";
import { tallyLabel } from "@/lib/tally-status";

export const MAX_ROWS = 5000;

export type ReportKey = "daily" | "monthly" | "supplier" | "product" | "gst" | "stock" | "pending" | "failed";
export type Filters = { from: string; to: string; supplier: string; product: string; category: string; tally: string };
export type Column = { key: string; label: string; money?: boolean; num?: boolean };
export type ReportResult = { columns: Column[]; rows: Record<string, string | number>[]; totals?: Record<string, number>; truncated: boolean };

export const REPORTS: { key: ReportKey; label: string; uses: (keyof Filters)[] }[] = [
  { key: "daily", label: "Daily Purchase", uses: ["from", "to", "supplier", "tally"] },
  { key: "monthly", label: "Monthly Purchase", uses: ["from", "to", "supplier", "tally"] },
  { key: "supplier", label: "Supplier Purchase", uses: ["from", "to", "supplier", "tally"] },
  { key: "product", label: "Product Purchase", uses: ["from", "to", "supplier", "product", "category"] },
  { key: "gst", label: "GST Purchase", uses: ["from", "to", "supplier", "tally"] },
  { key: "stock", label: "Stock Movement", uses: ["from", "to", "product", "category"] },
  { key: "pending", label: "Pending Tally Sync", uses: ["from", "to", "supplier"] },
  { key: "failed", label: "Failed Tally Sync", uses: ["from", "to", "supplier"] },
];

export const ALL = "__all";
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const sum = (rows: Record<string, string | number>[], cols: Column[]) =>
  Object.fromEntries(cols.filter((c) => c.money || c.num).map((c) => [c.key, r2(rows.reduce((s, r) => s + n(r[c.key]), 0))]));

type Inv = { id: string; invoice_number: string | null; invoice_date: string | null; tally_supplier_ledger_name: string | null; tally_supplier_gstin: string | null; taxable_amount: number; cgst: number; sgst: number; igst: number; cess: number; grand_total: number; tally_status: string; suppliers: { name: string; gstin: string | null } | null };

const supplierName = (invoice: Inv) => invoice.tally_supplier_ledger_name ?? invoice.suppliers?.name ?? "—";
const supplierGstin = (invoice: Inv) => invoice.tally_supplier_gstin ?? invoice.suppliers?.gstin ?? "";

async function confirmedInvoices(f: Filters, tallyIn?: string[]) {
  let q = supabase.from("purchase_invoices")
    .select("id, invoice_number, invoice_date, tally_supplier_ledger_name, tally_supplier_gstin, taxable_amount, cgst, sgst, igst, cess, grand_total, tally_status, suppliers(name, gstin)")
    .eq("status", "CONFIRMED").order("invoice_date").limit(MAX_ROWS + 1);
  if (f.from) q = q.gte("invoice_date", f.from);
  if (f.to) q = q.lte("invoice_date", f.to);
  if (f.supplier.startsWith("ledger:")) q = q.eq("tally_supplier_ledger_name", f.supplier.slice("ledger:".length));
  else if (f.supplier.startsWith("supplier:")) q = q.eq("supplier_id", f.supplier.slice("supplier:".length));
  else if (f.supplier !== ALL) q = q.eq("supplier_id", f.supplier);
  if (tallyIn) q = q.in("tally_status", tallyIn);
  else if (f.tally !== ALL) q = q.eq("tally_status", f.tally);
  const { data, error } = await q;
  if (error) throw error;
  return { rows: (data ?? []).slice(0, MAX_ROWS) as unknown as Inv[], truncated: (data?.length ?? 0) > MAX_ROWS };
}

function groupInvoices(invs: Inv[], keyOf: (i: Inv) => string, label: string): ReportResult["rows"] {
  const m = new Map<string, Record<string, string | number>>();
  for (const i of invs) {
    const k = keyOf(i);
    const r = m.get(k) ?? { [label]: k, bills: 0, taxable: 0, gst: 0, total: 0 };
    r["bills"] = n(r["bills"]) + 1;
    r["taxable"] = r2(n(r["taxable"]) + n(i.taxable_amount));
    r["gst"] = r2(n(r["gst"]) + n(i.cgst) + n(i.sgst) + n(i.igst) + n(i.cess));
    r["total"] = r2(n(r["total"]) + n(i.grand_total));
    m.set(k, r);
  }
  return [...m.values()];
}
const groupCols = (key: string, label: string): Column[] => [
  { key, label }, { key: "bills", label: "Bills", num: true }, { key: "taxable", label: "Taxable", money: true }, { key: "gst", label: "GST", money: true }, { key: "total", label: "Total", money: true },
];

export async function runReport(key: ReportKey, f: Filters): Promise<ReportResult> {
  if (key === "daily" || key === "monthly" || key === "supplier") {
    const { rows: invs, truncated } = await confirmedInvoices(f);
    const [k, label, fn] = key === "daily" ? ["date", "Date", (i: Inv) => i.invoice_date ?? "—"] as const
      : key === "monthly" ? ["month", "Month", (i: Inv) => (i.invoice_date ?? "—").slice(0, 7)] as const
      : ["supplier", "Supplier", supplierName] as const;
    const columns = groupCols(k, label);
    const rows = groupInvoices(invs, fn, k).sort((a, b) => (key === "supplier" ? n(b["total"]) - n(a["total"]) : String(a[k]).localeCompare(String(b[k]))));
    return { columns, rows, totals: sum(rows, columns), truncated };
  }

  if (key === "gst") {
    const { rows: invs, truncated } = await confirmedInvoices(f);
    const columns: Column[] = [
      { key: "date", label: "Date" }, { key: "invoice", label: "Invoice" }, { key: "supplier", label: "Supplier" }, { key: "gstin", label: "GSTIN" },
      { key: "taxable", label: "Taxable", money: true }, { key: "cgst", label: "CGST", money: true }, { key: "sgst", label: "SGST", money: true },
      { key: "igst", label: "IGST", money: true }, { key: "cess", label: "Cess", money: true }, { key: "total", label: "Total", money: true },
    ];
    const rows = invs.map((i) => ({ date: i.invoice_date ?? "", invoice: i.invoice_number ?? "", supplier: supplierName(i), gstin: supplierGstin(i),
      taxable: n(i.taxable_amount), cgst: n(i.cgst), sgst: n(i.sgst), igst: n(i.igst), cess: n(i.cess), total: n(i.grand_total) }));
    return { columns, rows, totals: sum(rows, columns), truncated };
  }

  if (key === "pending" || key === "failed") {
    const { rows: invs, truncated } = await confirmedInvoices(f, key === "pending" ? ["READY", "SYNCING", "WAITING_FOR_MASTER_RESOLUTION"] : ["FAILED"]);
    const ids = invs.map((i) => i.id);
    const q = ids.length ? await supabase.from("tally_sync_queue").select("purchase_id, attempts, last_error, updated_at").in("purchase_id", ids.slice(0, 1000)) : { data: [] };
    const byId = new Map((q.data ?? []).map((x) => [x.purchase_id, x]));
    const columns: Column[] = [
      { key: "date", label: "Date" }, { key: "invoice", label: "Invoice" }, { key: "supplier", label: "Supplier" }, { key: "total", label: "Total", money: true },
      { key: "status", label: "Tally status" }, { key: "attempts", label: "Attempts", num: true }, ...(key === "failed" ? [{ key: "error", label: "Last error" }] : []),
    ];
    const rows = invs.map((i) => ({ date: i.invoice_date ?? "", invoice: i.invoice_number ?? "", supplier: supplierName(i), total: n(i.grand_total),
      status: tallyLabel(i.tally_status), attempts: n(byId.get(i.id)?.attempts), ...(key === "failed" ? { error: byId.get(i.id)?.last_error ?? "" } : {}) }));
    return { columns, rows, totals: { total: sum(rows, columns)["total"] ?? 0 }, truncated };
  }

  if (key === "product") {
    let q = supabase.from("purchase_items")
      .select("quantity, free_quantity, taxable_amount, cgst_amount, sgst_amount, igst_amount, cess_amount, total_amount, products!inner(id, name, category, unit), purchase_invoices!inner(status, invoice_date, supplier_id, tally_supplier_ledger_name)")
      .eq("purchase_invoices.status", "CONFIRMED").limit(MAX_ROWS + 1);
    if (f.from) q = q.gte("purchase_invoices.invoice_date", f.from);
    if (f.to) q = q.lte("purchase_invoices.invoice_date", f.to);
    if (f.supplier.startsWith("ledger:")) q = q.eq("purchase_invoices.tally_supplier_ledger_name", f.supplier.slice("ledger:".length));
    else if (f.supplier.startsWith("supplier:")) q = q.eq("purchase_invoices.supplier_id", f.supplier.slice("supplier:".length));
    else if (f.supplier !== ALL) q = q.eq("purchase_invoices.supplier_id", f.supplier);
    if (f.product !== ALL) q = q.eq("product_id", f.product);
    if (f.category !== ALL) q = q.eq("products.category", f.category);
    const { data, error } = await q;
    if (error) throw error;
    const m = new Map<string, Record<string, string | number>>();
    for (const it of (data ?? []).slice(0, MAX_ROWS)) {
      const p = it.products as unknown as { id: string; name: string; category: string | null; unit: string | null };
      const r = m.get(p.id) ?? { product: p.name, category: p.category ?? "", unit: p.unit ?? "", qty: 0, free: 0, taxable: 0, gst: 0, total: 0 };
      r["qty"] = n(r["qty"]) + n(it.quantity);
      r["free"] = n(r["free"]) + n(it.free_quantity);
      r["taxable"] = r2(n(r["taxable"]) + n(it.taxable_amount));
      r["gst"] = r2(n(r["gst"]) + n(it.cgst_amount) + n(it.sgst_amount) + n(it.igst_amount) + n(it.cess_amount));
      r["total"] = r2(n(r["total"]) + n(it.total_amount));
      m.set(p.id, r);
    }
    const columns: Column[] = [
      { key: "product", label: "Product" }, { key: "category", label: "Category" }, { key: "unit", label: "Unit" }, { key: "qty", label: "Qty bought", num: true },
      { key: "free", label: "Free qty", num: true }, { key: "taxable", label: "Taxable", money: true }, { key: "gst", label: "GST", money: true }, { key: "total", label: "Total", money: true },
    ];
    const rows = [...m.values()].sort((a, b) => n(b["total"]) - n(a["total"]));
    return { columns, rows, totals: sum(rows, columns), truncated: (data?.length ?? 0) > MAX_ROWS };
  }

  // stock
  let q = supabase.from("stock_movements")
    .select("created_at, movement_type, quantity, balance_before, balance_after, products!inner(name, category), purchase_invoices(invoice_number)")
    .order("created_at", { ascending: false }).limit(MAX_ROWS + 1);
  if (f.from) q = q.gte("created_at", f.from);
  if (f.to) q = q.lt("created_at", new Date(new Date(f.to).getTime() + 86400000).toISOString().slice(0, 10));
  if (f.product !== ALL) q = q.eq("product_id", f.product);
  if (f.category !== ALL) q = q.eq("products.category", f.category);
  const { data, error } = await q;
  if (error) throw error;
  const columns: Column[] = [
    { key: "date", label: "Date" }, { key: "product", label: "Product" }, { key: "type", label: "Type" }, { key: "invoice", label: "Invoice" },
    { key: "qty", label: "Qty", num: true }, { key: "before", label: "Before", num: true }, { key: "after", label: "After", num: true },
  ];
  const rows = (data ?? []).slice(0, MAX_ROWS).map((s) => ({
    date: new Date(s.created_at).toLocaleString("en-IN"), product: (s.products as unknown as { name: string }).name, type: s.movement_type,
    invoice: (s.purchase_invoices as { invoice_number: string | null } | null)?.invoice_number ?? "", qty: n(s.quantity), before: n(s.balance_before), after: n(s.balance_after),
  }));
  return { columns, rows, totals: { qty: sum(rows, columns)["qty"] ?? 0 }, truncated: (data?.length ?? 0) > MAX_ROWS };
}

// ---------- export ----------
const matrix = (r: ReportResult) => {
  const body = r.rows.map((row) => r.columns.map((c) => row[c.key] ?? ""));
  if (r.totals) body.push(r.columns.map((c, i) => (i === 0 ? "Total" : r.totals![c.key] ?? "")));
  return { head: r.columns.map((c) => c.label), body };
};
const download = (blob: Blob, name: string) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

export function exportCsv(r: ReportResult, name: string) {
  const { head, body } = matrix(r);
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [head, ...body].map((row) => row.map(esc).join(",")).join("\r\n");
  download(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }), `${name}.csv`);
}

export async function exportExcel(r: ReportResult, name: string, title: string) {
  const XLSX = await import("xlsx");
  const { head, body } = matrix(r);
  const ws = XLSX.utils.aoa_to_sheet([head, ...body]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
  XLSX.writeFile(wb, `${name}.xlsx`);
}

export async function exportPdf(r: ReportResult, name: string, title: string, subtitle: string) {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ orientation: r.columns.length > 6 ? "landscape" : "portrait" });
  doc.setFontSize(14);
  doc.text(title, 14, 16);
  doc.setFontSize(9);
  doc.text(subtitle, 14, 22);
  const { head, body } = matrix(r);
  autoTable(doc, { head: [head], body: body.map((row) => row.map((v) => (typeof v === "number" ? v.toFixed(2).replace(/\.00$/, "") : String(v)))), startY: 26, styles: { fontSize: 8 }, headStyles: { fillColor: [34, 84, 61] } });
  doc.save(`${name}.pdf`);
}
