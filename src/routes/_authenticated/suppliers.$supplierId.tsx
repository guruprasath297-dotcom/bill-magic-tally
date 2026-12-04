import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Pencil, ReceiptText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, TableSkeleton } from "@/components/state-views";
import { SupplierForm } from "@/components/supplier-form";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/suppliers/$supplierId")({
  head: () => ({
    meta: [
      { title: `Supplier — ${APP_NAME}` },
      { name: "description", content: "Supplier details and purchase history." },
      { property: "og:title", content: `Supplier — ${APP_NAME}` },
      { property: "og:description", content: "Supplier details and purchase history." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SupplierDetail,
});

function SupplierDetail() {
  const { supplierId } = Route.useParams();
  const [editOpen, setEditOpen] = useState(false);

  const q = useQuery({
    queryKey: ["supplier", supplierId],
    queryFn: async () => {
      const [s, inv] = await Promise.all([
        supabase.from("suppliers").select("*").eq("id", supplierId).maybeSingle(),
        supabase.from("purchase_invoices").select("id, invoice_number, invoice_date, grand_total, status").eq("supplier_id", supplierId).order("invoice_date", { ascending: false, nullsFirst: false }),
      ]);
      if (s.error) throw s.error;
      if (inv.error) throw inv.error;
      return { supplier: s.data, invoices: inv.data };
    },
  });

  if (q.isLoading) return <TableSkeleton rows={6} />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const s = q.data?.supplier;
  if (!s) return <EmptyState icon={ReceiptText} title="Supplier not found" description="It may have been removed, or belongs to another company." action={<Button asChild variant="outline"><Link to="/suppliers">Back to suppliers</Link></Button>} />;

  const invoices = q.data!.invoices;
  const total = invoices.reduce((a, b) => a + Number(b.grand_total), 0);

  const info: [string, string | null][] = [
    ["GSTIN", s.gstin], ["Phone", s.phone], ["Email", s.email], ["State", s.state ? `${s.state}${s.state_code ? ` (${s.state_code})` : ""}` : null],
    ["Payment terms", s.payment_terms], ["Tally ledger", s.tally_ledger_name], ["Address", s.address],
  ];

  return (
    <div className="space-y-6">
      <Link to="/suppliers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Suppliers</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold">{s.name}</h1>
          <Badge variant={s.active ? "secondary" : "outline"} className="mt-2">{s.active ? "Active" : "Inactive"}</Badge>
        </div>
        <Button variant="outline" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4" /> Edit</Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Total purchase amount" value={formatINR(total)} />
        <Stat label="Number of invoices" value={String(invoices.length)} />
        <Stat label="Average invoice" value={invoices.length ? formatINR(total / invoices.length) : "—"} />
      </div>

      <div className="rounded-lg border bg-card p-6">
        <h2 className="mb-4 text-lg font-semibold">Supplier information</h2>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          {info.map(([k, v]) => <div key={k}><dt className="text-muted-foreground">{k}</dt><dd className="mt-0.5 font-medium">{v || "—"}</dd></div>)}
        </dl>
      </div>

      <div>
        <h2 className="mb-3 text-lg font-semibold">Recent purchases</h2>
        {!invoices.length ? (
          <EmptyState icon={ReceiptText} title="No purchases from this supplier yet" description="Invoices linked to this supplier will appear here." />
        ) : (
          <div className="rounded-lg border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Invoice</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
              <TableBody>
                {invoices.slice(0, 10).map((i) => (
                  <TableRow key={i.id}><TableCell>{i.invoice_date ?? "—"}</TableCell><TableCell>{i.invoice_number ?? "—"}</TableCell><TableCell><Badge variant="secondary">{i.status}</Badge></TableCell><TableCell className="text-right tabular-nums">{formatINR(Number(i.grand_total))}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
      <SupplierForm open={editOpen} onOpenChange={setEditOpen} supplier={s} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border bg-card p-5"><div className="text-sm text-muted-foreground">{label}</div><div className="mt-2 font-display text-2xl font-semibold tabular-nums">{value}</div></div>;
}
