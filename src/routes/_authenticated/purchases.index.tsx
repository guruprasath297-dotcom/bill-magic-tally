import { TALLY_STATUSES, tallyLabel } from "@/lib/tally-status";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ReceiptText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR, useMembership } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";
import { TALLY_SYNC_DIAGNOSTIC_LABELS, type TallySyncDiagnosticStatus } from "@/lib/tally/sync-diagnostics";

export const Route = createFileRoute("/_authenticated/purchases/")({
  head: () => ({
    meta: [
      { title: `Purchases — ${APP_NAME}` },
      { name: "description", content: "Purchase history with filters for date, supplier and status." },
      { property: "og:title", content: `Purchases — ${APP_NAME}` },
      { property: "og:description", content: "Purchase history with filters for date, supplier and status." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Purchases,
});

const STATUSES = ["DRAFT", "AI_PROCESSING", "AI_PROCESSING_FAILED", "PENDING_REVIEW", "CONFIRMED", "CANCELLED"];
const TALLY = TALLY_STATUSES as readonly string[];
const EDITABLE = ["DRAFT", "PENDING_REVIEW", "AI_PROCESSING_FAILED"];
const ALL = "__all";
const PAGE = 50;

function Purchases() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: m } = useMembership();
  const companyId = m?.company?.id;
  const canWrite = !!m?.roles.some((r) => r !== "VIEWER");
  const [f, setFRaw] = useState({ from: "", to: "", supplier: ALL, status: ALL, tally: ALL, search: "" });
  const [page, setPage] = useState(0);
  const setF = (v: typeof f) => { setFRaw(v); setPage(0); };

  const suppliers = useQuery({
    queryKey: ["purchase-supplier-filter-options", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      if (!companyId) return [];
      const [local, tally] = await Promise.all([
        supabase.from("suppliers").select("id, name").eq("company_id", companyId).eq("active", true).order("name"),
        supabase.from("purchase_invoices").select("tally_supplier_ledger_name").eq("company_id", companyId).not("tally_supplier_ledger_name", "is", null).order("tally_supplier_ledger_name").limit(1000),
      ]);
      if (local.error) throw local.error;
      if (tally.error) throw tally.error;
      const localOptions = (local.data ?? []).map((supplier) => ({ v: `supplier:${supplier.id}`, l: supplier.name }));
      const tallyNames = [...new Set((tally.data ?? []).flatMap((row) => row.tally_supplier_ledger_name ? [row.tally_supplier_ledger_name] : []))];
      const tallyOptions = tallyNames.map((name) => ({ v: `ledger:${name}`, l: `${name} · Tally` }));
      return [...localOptions, ...tallyOptions];
    },
  });
  const { data, isLoading } = useQuery({
    queryKey: ["purchases", f, page],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase.from("purchase_invoices")
        .select("id, invoice_number, invoice_date, tally_supplier_ledger_name, created_at, grand_total, status, tally_status, suppliers(name), purchase_items(count)", { count: "exact" })
        .order("invoice_date", { ascending: false, nullsFirst: true }).order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
      const term = f.search.trim().replace(/[%,()]/g, "");
      if (term) q = q.ilike("invoice_number", `%${term}%`);
      if (f.from) q = q.gte("invoice_date", f.from);
      if (f.to) q = q.lte("invoice_date", f.to);
      if (f.supplier.startsWith("ledger:")) q = q.eq("tally_supplier_ledger_name", f.supplier.slice("ledger:".length));
      else if (f.supplier.startsWith("supplier:")) q = q.eq("supplier_id", f.supplier.slice("supplier:".length));
      else if (f.supplier !== ALL) q = q.eq("supplier_id", f.supplier);
      if (f.status !== ALL) q = q.eq("status", f.status);
      if (f.tally !== ALL) q = q.eq("tally_status", f.tally);
      const { data, error, count } = await q;
      if (error) throw error;
      const pageRows = data ?? [];
      const purchaseIds = pageRows.map((purchase) => purchase.id);
      const diagnostics = purchaseIds.length
        ? await supabase.from("tally_purchase_sync_diagnostics").select("purchase_id, status, attempt_number").in("purchase_id", purchaseIds).order("attempt_number", { ascending: false })
        : { data: [], error: null };
      if (diagnostics.error) throw diagnostics.error;
      const latestStatusByPurchase = new Map<string, string>();
      for (const diagnostic of diagnostics.data ?? []) {
        if (!latestStatusByPurchase.has(diagnostic.purchase_id)) latestStatusByPurchase.set(diagnostic.purchase_id, diagnostic.status);
      }
      return {
        rows: pageRows.map((purchase) => ({ ...purchase, diagnosticStatus: latestStatusByPurchase.get(purchase.id) ?? null })),
        count: count ?? 0,
      };
    },
  });
  const rows = data?.rows ?? [];
  const pages = Math.max(1, Math.ceil((data?.count ?? 0) / PAGE));

  async function cancel(id: string) {
    if (!window.confirm("Cancel this purchase? Stock from a confirmed purchase will be reversed.")) return;
    const { error } = await supabase.rpc("cancel_purchase", { _purchase: id });
    if (error) toast.error(error.message); else { toast.success("Purchase cancelled."); qc.invalidateQueries({ queryKey: ["purchases"] }); }
  }
  const filtered = f.search || f.from || f.to || f.supplier !== ALL || f.status !== ALL || f.tally !== ALL;
  const sel = (label: string, key: "supplier" | "status" | "tally", opts: { v: string; l: string }[]) => (
    <div><Label className="text-xs">{label}</Label>
      <Select value={f[key]} onValueChange={(v) => setF({ ...f, [key]: v })}>
        <SelectTrigger className="mt-1 w-full sm:w-44"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value={ALL}>All</SelectItem>{opts.map((o) => <SelectItem key={o.v} value={o.v}>{o.l}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  return (
    <div>
      <PageHeader title="Purchases" description="Every purchase bill saved for your company." action={<Button asChild><Link to="/scan">Scan New Bill</Link></Button>} />
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3">
        <div><Label className="text-xs">Invoice no</Label><Input className="mt-1 w-full sm:w-40" placeholder="Search…" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} /></div>
        <div><Label className="text-xs">From</Label><Input type="date" className="mt-1" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div><Label className="text-xs">To</Label><Input type="date" className="mt-1" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
        {sel("Supplier", "supplier", suppliers.data ?? [])}
        {sel("Status", "status", STATUSES.map((s) => ({ v: s, l: s.replace(/_/g, " ") })))}
        {sel("Tally status", "tally", TALLY.map((s) => ({ v: s, l: tallyLabel(s) })))}
        {filtered && <Button variant="ghost" onClick={() => setF({ from: "", to: "", supplier: ALL, status: ALL, tally: ALL, search: "" })}>Clear</Button>}
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !rows.length ? (
        <EmptyState icon={ReceiptText} title={filtered ? "No purchases match these filters" : "No purchases yet"} description={filtered ? "Try changing the filters." : "Bills you scan will be listed here."} action={filtered ? undefined : <Button asChild><Link to="/scan">Scan New Bill</Link></Button>} />
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Invoice No</TableHead><TableHead>Supplier</TableHead><TableHead className="text-right">Items</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead><TableHead>Tally Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((p) => {
                const go = () => navigate({ to: "/purchases/$purchaseId", params: { purchaseId: p.id } });
                return (
                  <TableRow key={p.id}>
                    <TableCell>{p.invoice_date ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{p.invoice_number ?? "—"}</TableCell>
                    <TableCell>{p.tally_supplier_ledger_name ?? (p.suppliers as { name: string } | null)?.name ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{(p.purchase_items as unknown as { count: number }[])?.[0]?.count ?? 0}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatINR(Number(p.grand_total))}</TableCell>
                    <TableCell><Badge variant={p.status === "CONFIRMED" ? "default" : p.status === "AI_PROCESSING_FAILED" || p.status === "CANCELLED" ? "destructive" : "secondary"}>{p.status.replace(/_/g, " ")}</Badge></TableCell>
                    <TableCell><Badge variant="outline">{["READY", "SYNCING"].includes(p.tally_status) ? tallyLabel(p.tally_status) : p.diagnosticStatus ? TALLY_SYNC_DIAGNOSTIC_LABELS[p.diagnosticStatus as TallySyncDiagnosticStatus] : tallyLabel(p.tally_status)}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Button size="sm" variant="ghost" onClick={go}>View</Button>
                      {canWrite && EDITABLE.includes(p.status) && <Button size="sm" variant="ghost" onClick={go}>Edit</Button>}
                      {canWrite && p.status !== "CANCELLED" && !["SYNCED", "SYNCING"].includes(p.tally_status) && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => cancel(p.id)}>Cancel</Button>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t p-3 text-sm">
            <span className="text-muted-foreground">Page {page + 1} of {pages} · {(data?.count ?? 0).toLocaleString("en-IN")} bills</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((x) => x - 1)}>Previous</Button>
              <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage((x) => x + 1)}>Next</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
