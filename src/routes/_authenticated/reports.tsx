import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, FileSpreadsheet, FileText, FileDown } from "lucide-react";
import { PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { supabase } from "@/integrations/supabase/client";
import { APP_NAME } from "@/lib/app-config";
import { formatINR, useMembership } from "@/lib/company";
import { TALLY_STATUSES, tallyLabel } from "@/lib/tally-status";
import { ALL, MAX_ROWS, REPORTS, exportCsv, exportExcel, exportPdf, runReport, type Filters, type ReportKey } from "@/lib/reports";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({
    meta: [
      { title: `Reports — ${APP_NAME}` },
      { name: "description", content: "Purchase, supplier, product, GST, stock and Tally sync reports with CSV, Excel and PDF export." },
      { property: "og:title", content: `Reports — ${APP_NAME}` },
      { property: "og:description", content: "Purchase, supplier, product, GST, stock and Tally sync reports." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Reports,
});

const today = new Date();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = iso(new Date(today.getFullYear(), today.getMonth(), 1));

function Reports() {
  const { data: m } = useMembership();
  const companyId = m?.company?.id;
  const [key, setKey] = useState<ReportKey>("daily");
  const [f, setF] = useState<Filters>({ from: monthStart, to: iso(today), supplier: ALL, product: ALL, category: ALL, tally: ALL });
  const def = REPORTS.find((r) => r.key === key)!;

  const opts = useQuery({
    queryKey: ["report-options", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      if (!companyId) return { suppliers: [], products: [], categories: [] };
      const [s, p, purchases] = await Promise.all([
        supabase.from("suppliers").select("id, name").eq("company_id", companyId).order("name").limit(1000),
        supabase.from("products").select("id, name, category").order("name").limit(2000),
        supabase.from("purchase_invoices").select("tally_supplier_ledger_name").eq("company_id", companyId).not("tally_supplier_ledger_name", "is", null).limit(1000),
      ]);
      if (s.error) throw s.error;
      if (p.error) throw p.error;
      if (purchases.error) throw purchases.error;
      const cats = [...new Set((p.data ?? []).map((x) => x.category).filter(Boolean) as string[])].sort();
      const localSuppliers = (s.data ?? []).map((supplier) => ({ v: `supplier:${supplier.id}`, l: supplier.name }));
      const tallySuppliers = [...new Set((purchases.data ?? []).flatMap((purchase) => purchase.tally_supplier_ledger_name ? [purchase.tally_supplier_ledger_name] : []))]
        .map((name) => ({ v: `ledger:${name}`, l: `${name} · Tally` }));
      return { suppliers: [...localSuppliers, ...tallySuppliers], products: p.data ?? [], categories: cats };
    },
  });

  const effective = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, def.uses.includes(k as keyof Filters) ? v : k === "from" || k === "to" ? "" : ALL])) as Filters;
  const { data: r, isLoading, error } = useQuery({ queryKey: ["report", key, effective], queryFn: () => runReport(key, effective) });

  const fileName = `${def.label.replace(/\s+/g, "-").toLowerCase()}-${f.from || "start"}-to-${f.to || "today"}`;
  const subtitle = `${m?.company?.name ?? ""} · ${f.from || "start"} to ${f.to || "today"} · generated ${new Date().toLocaleString("en-IN")}`;
  const doExport = async (kind: "csv" | "xlsx" | "pdf") => {
    if (!r || r.rows.length === 0) return toast.error("Nothing to export for these filters.");
    try {
      if (kind === "csv") exportCsv(r, fileName);
      else if (kind === "xlsx") await exportExcel(r, fileName, def.label);
      else await exportPdf(r, fileName, `${def.label} Report`, subtitle);
    } catch { toast.error("Export failed. Please try again."); }
    return undefined;
  };

  const sel = (label: string, k: keyof Filters, items: { v: string; l: string }[]) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Select value={f[k]} onValueChange={(v) => setF((x) => ({ ...x, [k]: v }))}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value={ALL}>All</SelectItem>{items.map((i) => <SelectItem key={i.v} value={i.v}>{i.l}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
  const fmt = (v: string | number | undefined, money?: boolean, num?: boolean) =>
    v === undefined || v === "" ? "" : money ? formatINR(Number(v)) : num ? Number(v).toLocaleString("en-IN") : String(v);

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description="Built from confirmed purchases and real stock records only." />

      <div className="flex gap-2 overflow-x-auto pb-1">
        {REPORTS.map((x) => (
          <Button key={x.key} size="sm" variant={x.key === key ? "default" : "outline"} onClick={() => setKey(x.key)} className="shrink-0">{x.label}</Button>
        ))}
      </div>

      <Card>
        <CardContent className="grid grid-cols-2 gap-3 pt-6 md:grid-cols-3 lg:grid-cols-6">
          <div className="space-y-1.5"><Label htmlFor="from">From</Label><Input id="from" type="date" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} /></div>
          <div className="space-y-1.5"><Label htmlFor="to">To</Label><Input id="to" type="date" value={f.to} onChange={(e) => setF((x) => ({ ...x, to: e.target.value }))} /></div>
          {def.uses.includes("supplier") && sel("Supplier", "supplier", opts.data?.suppliers ?? [])}
          {def.uses.includes("product") && sel("Product", "product", (opts.data?.products ?? []).map((p) => ({ v: p.id, l: p.name })))}
          {def.uses.includes("category") && sel("Category", "category", (opts.data?.categories ?? []).map((c) => ({ v: c, l: c })))}
          {def.uses.includes("tally") && sel("Tally status", "tally", TALLY_STATUSES.map((s) => ({ v: s, l: tallyLabel(s) })))}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{isLoading ? "Loading…" : r ? `${r.rows.length.toLocaleString("en-IN")} rows` : ""}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => doExport("csv")}><FileDown className="h-4 w-4" />CSV</Button>
          <Button size="sm" variant="outline" onClick={() => doExport("xlsx")}><FileSpreadsheet className="h-4 w-4" />Excel</Button>
          <Button size="sm" variant="outline" onClick={() => doExport("pdf")}><FileText className="h-4 w-4" />PDF</Button>
        </div>
      </div>

      {r?.truncated && <Alert><AlertTriangle className="h-4 w-4" /><AlertDescription>Only the first {MAX_ROWS.toLocaleString("en-IN")} records are included. Narrow the date range for a complete report.</AlertDescription></Alert>}
      {error && <Alert variant="destructive"><AlertDescription>Could not load this report. Check your internet connection and try again.</AlertDescription></Alert>}

      {r && (
        <Card>
          <CardContent className="p-0">
            {r.rows.length === 0 ? <p className="p-6 text-sm text-muted-foreground">No records for these filters.</p> : (
              <div className="max-h-[70vh] overflow-auto">
                <Table>
                  <TableHeader><TableRow>{r.columns.map((c) => <TableHead key={c.key} className={c.money || c.num ? "text-right" : ""}>{c.label}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {r.rows.slice(0, 500).map((row, i) => (
                      <TableRow key={i}>{r.columns.map((c) => <TableCell key={c.key} className={c.money || c.num ? "text-right tabular-nums" : "max-w-[260px] truncate"}>{fmt(row[c.key], c.money, c.num)}</TableCell>)}</TableRow>
                    ))}
                  </TableBody>
                  {r.totals && (
                    <TableFooter><TableRow>{r.columns.map((c, i) => <TableCell key={c.key} className={c.money || c.num ? "text-right tabular-nums" : ""}>{i === 0 ? "Total" : fmt(r.totals![c.key], c.money, c.num)}</TableCell>)}</TableRow></TableFooter>
                  )}
                </Table>
                {r.rows.length > 500 && <p className="p-3 text-xs text-muted-foreground">Showing 500 of {r.rows.length.toLocaleString("en-IN")} rows on screen. Exports include all rows.</p>}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
