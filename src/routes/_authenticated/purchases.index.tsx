import { TALLY_STATUSES, tallyLabel } from "@/lib/tally-status";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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

export const Route = createFileRoute("/_authenticated/purchases/")({
  head: () => ({
    meta: [
      { title: `Purchases — ${APP_NAME}` },
      { name: "description", content: "Purchase history with filters for date, supplier and status." },
      { property: "og:title", content: `Purchases — ${APP_NAME}` },
      { property: "og:description", content: "Purchase history with filters for date, supplier and status." },
    ],
  }),
  component: Purchases,
});

const STATUSES = ["DRAFT", "AI_PROCESSING", "AI_PROCESSING_FAILED", "PENDING_REVIEW", "CONFIRMED", "CANCELLED"];
const TALLY = TALLY_STATUSES as readonly string[];
const EDITABLE = ["DRAFT", "PENDING_REVIEW", "AI_PROCESSING_FAILED"];
const ALL = "__all";

function Purchases() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: m } = useMembership();
  const canWrite = !!m?.roles.some((r) => r !== "VIEWER");
  const [f, setF] = useState({ from: "", to: "", supplier: ALL, status: ALL, tally: ALL });

  const suppliers = useQuery({ queryKey: ["supplier-options"], queryFn: async () => (await supabase.from("suppliers").select("id, name, gstin").eq("active", true).order("name")).data ?? [] });
  const { data, isLoading } = useQuery({
    queryKey: ["purchases", f],
    queryFn: async () => {
      let q = supabase.from("purchase_invoices")
        .select("id, invoice_number, invoice_date, created_at, grand_total, status, tally_status, suppliers(name), purchase_items(count)")
        .order("invoice_date", { ascending: false, nullsFirst: true }).order("created_at", { ascending: false }).limit(200);
      if (f.from) q = q.gte("invoice_date", f.from);
      if (f.to) q = q.lte("invoice_date", f.to);
      if (f.supplier !== ALL) q = q.eq("supplier_id", f.supplier);
      if (f.status !== ALL) q = q.eq("status", f.status);
      if (f.tally !== ALL) q = q.eq("tally_status", f.tally);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  async function cancel(id: string) {
    if (!window.confirm("Cancel this purchase? Stock from a confirmed purchase will be reversed.")) return;
    const { error } = await supabase.rpc("cancel_purchase", { _purchase: id });
    if (error) toast.error(error.message); else { toast.success("Purchase cancelled."); qc.invalidateQueries({ queryKey: ["purchases"] }); }
  }
  const filtered = f.from || f.to || f.supplier !== ALL || f.status !== ALL || f.tally !== ALL;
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
        <div><Label className="text-xs">From</Label><Input type="date" className="mt-1" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div><Label className="text-xs">To</Label><Input type="date" className="mt-1" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
        {sel("Supplier", "supplier", (suppliers.data ?? []).map((s) => ({ v: s.id, l: s.name })))}
        {sel("Status", "status", STATUSES.map((s) => ({ v: s, l: s.replace(/_/g, " ") })))}
        {sel("Tally status", "tally", TALLY.map((s) => ({ v: s, l: tallyLabel(s) })))}
        {filtered && <Button variant="ghost" onClick={() => setF({ from: "", to: "", supplier: ALL, status: ALL, tally: ALL })}>Clear</Button>}
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !data?.length ? (
        <EmptyState icon={ReceiptText} title={filtered ? "No purchases match these filters" : "No purchases yet"} description={filtered ? "Try changing the filters." : "Bills you scan will be listed here."} action={filtered ? undefined : <Button asChild><Link to="/scan">Scan New Bill</Link></Button>} />
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Invoice No</TableHead><TableHead>Supplier</TableHead><TableHead className="text-right">Items</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead><TableHead>Tally Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((p) => {
                const go = () => navigate({ to: "/purchases/$purchaseId", params: { purchaseId: p.id } });
                return (
                  <TableRow key={p.id}>
                    <TableCell>{p.invoice_date ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{p.invoice_number ?? "—"}</TableCell>
                    <TableCell>{(p.suppliers as { name: string } | null)?.name ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{(p.purchase_items as unknown as { count: number }[])?.[0]?.count ?? 0}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatINR(Number(p.grand_total))}</TableCell>
                    <TableCell><Badge variant={p.status === "CONFIRMED" ? "default" : p.status === "AI_PROCESSING_FAILED" || p.status === "CANCELLED" ? "destructive" : "secondary"}>{p.status.replace(/_/g, " ")}</Badge></TableCell>
                    <TableCell><Badge variant="outline">{tallyLabel(p.tally_status)}</Badge></TableCell>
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
        </div>
      )}
    </div>
  );
}
