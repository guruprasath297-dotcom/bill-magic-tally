import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, History, Package, Pencil, ReceiptText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, TableSkeleton } from "@/components/state-views";
import { ProductForm } from "@/components/product-form";
import { AliasManager } from "@/components/alias-manager";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/products/$productId")({
  head: () => ({
    meta: [
      { title: `Product — ${APP_NAME}` },
      { name: "description", content: "Product details, stock movements and purchase history." },
      { property: "og:title", content: `Product — ${APP_NAME}` },
      { property: "og:description", content: "Product details, stock movements and purchase history." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProductDetail,
});

type PurchaseLine = { id: string; quantity: number; rate: number; total_amount: number; purchase_invoices: { invoice_number: string | null; invoice_date: string | null; tally_supplier_ledger_name: string | null; suppliers: { name: string } | null } | null };

function ProductDetail() {
  const { productId } = Route.useParams();
  const [editOpen, setEditOpen] = useState(false);

  const q = useQuery({
    queryKey: ["product", productId],
    queryFn: async () => {
      const [p, mv, items] = await Promise.all([
        supabase.from("products").select("*").eq("id", productId).maybeSingle(),
        supabase.from("stock_movements").select("id, movement_type, quantity, balance_before, balance_after, created_at").eq("product_id", productId).order("created_at", { ascending: false }).limit(10),
        supabase.from("purchase_items").select("id, quantity, rate, total_amount, purchase_invoices(invoice_number, invoice_date, tally_supplier_ledger_name, suppliers(name))").eq("product_id", productId).order("created_at", { ascending: false }).limit(10),
      ]);
      if (p.error) throw p.error;
      if (mv.error) throw mv.error;
      if (items.error) throw items.error;
      return { product: p.data, movements: mv.data, purchases: items.data as unknown as PurchaseLine[] };
    },
  });

  if (q.isLoading) return <TableSkeleton rows={6} />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const p = q.data?.product;
  if (!p) return <EmptyState icon={Package} title="Product not found" description="It may have been removed, or belongs to another company." action={<Button asChild variant="outline"><Link to="/products">Back to products</Link></Button>} />;
  const { movements, purchases } = q.data!;
  const low = Number(p.minimum_stock) > 0 && Number(p.current_stock) <= Number(p.minimum_stock);

  const info: [string, string | null][] = [
    ["SKU", p.sku], ["Barcode", p.barcode], ["HSN", p.hsn], ["Category", p.category], ["Brand", p.brand], ["Unit", p.unit], ["Tally stock item", p.tally_stock_item_name],
  ];

  return (
    <div className="space-y-6">
      <Link to="/products" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Products</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold">{p.name}</h1>
          <div className="mt-2 flex gap-2">
            <Badge variant={p.active ? "secondary" : "outline"}>{p.active ? "Active" : "Inactive"}</Badge>
            {low && <Badge variant="destructive">Below minimum stock</Badge>}
          </div>
        </div>
        <Button variant="outline" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4" /> Edit</Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Current stock" value={`${Number(p.current_stock)} ${p.unit ?? ""}`} />
        <Stat label="Minimum stock" value={`${Number(p.minimum_stock)} ${p.unit ?? ""}`} />
        <Stat label="Purchase rate" value={formatINR(Number(p.purchase_rate))} />
        <Stat label="Selling rate" value={formatINR(Number(p.selling_rate))} />
        <Stat label="GST" value={`${Number(p.gst_percent)}%`} />
      </div>

      <div className="rounded-lg border bg-card p-6">
        <h2 className="mb-4 text-lg font-semibold">Product information</h2>
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          {info.map(([k, v]) => <div key={k}><dt className="text-muted-foreground">{k}</dt><dd className="mt-0.5 font-medium">{v || "—"}</dd></div>)}
        </dl>
      </div>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Recent stock movements</h2>
        {!movements.length ? <EmptyState icon={History} title="No stock movements yet" description="Stock changes from purchases will be recorded here." /> : (
          <div className="rounded-lg border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Before</TableHead><TableHead className="text-right">After</TableHead></TableRow></TableHeader>
              <TableBody>{movements.map((m) => (
                <TableRow key={m.id}><TableCell>{new Date(m.created_at).toLocaleDateString("en-IN")}</TableCell><TableCell><Badge variant="outline">{m.movement_type}</Badge></TableCell><TableCell className="text-right tabular-nums">{Number(m.quantity)}</TableCell><TableCell className="text-right tabular-nums">{Number(m.balance_before)}</TableCell><TableCell className="text-right tabular-nums">{Number(m.balance_after)}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Recent purchases</h2>
        {!purchases.length ? <EmptyState icon={ReceiptText} title="Not purchased yet" description="Purchase lines for this product will show here." /> : (
          <div className="rounded-lg border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Invoice</TableHead><TableHead>Supplier</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Rate</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
              <TableBody>{purchases.map((l) => (
                <TableRow key={l.id}><TableCell>{l.purchase_invoices?.invoice_date ?? "—"}</TableCell><TableCell>{l.purchase_invoices?.invoice_number ?? "—"}</TableCell><TableCell>{l.purchase_invoices?.tally_supplier_ledger_name ?? l.purchase_invoices?.suppliers?.name ?? "—"}</TableCell><TableCell className="text-right tabular-nums">{Number(l.quantity)}</TableCell><TableCell className="text-right tabular-nums">{formatINR(Number(l.rate))}</TableCell><TableCell className="text-right tabular-nums">{formatINR(Number(l.total_amount))}</TableCell></TableRow>
              ))}</TableBody>
            </Table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Invoice name aliases</h2>
        <AliasManager productId={p.id} />
      </section>

      <ProductForm open={editOpen} onOpenChange={setEditOpen} product={p} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border bg-card p-4"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</div></div>;
}
