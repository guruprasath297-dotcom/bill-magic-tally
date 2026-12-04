import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, Package, Pencil, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { ErrorState, TableSkeleton } from "@/components/state-views";
import { ProductForm } from "@/components/product-form";
import { AliasManager } from "@/components/alias-manager";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/products/")({
  head: () => ({
    meta: [
      { title: `Products — ${APP_NAME}` },
      { name: "description", content: "Manage stock items, rates, GST and invoice name aliases." },
      { property: "og:title", content: `Products — ${APP_NAME}` },
      { property: "og:description", content: "Manage stock items, rates, GST and invoice name aliases." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Products,
});

type Product = Tables<"products">;

function Products() {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("active");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);

  const q = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const categories = useMemo(() => [...new Set((q.data ?? []).map((p) => p.category).filter(Boolean) as string[])].sort(), [q.data]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((p) =>
      (status === "all" || (status === "active" ? p.active : !p.active)) &&
      (category === "all" || p.category === category) &&
      (!s || [p.name, p.sku, p.barcode, p.hsn, p.brand].some((v) => v?.toLowerCase().includes(s))),
    );
  }, [q.data, search, category, status]);

  const openAdd = () => { setEditing(null); setFormOpen(true); };

  return (
    <div>
      <PageHeader title="Products" description="Your stock items and the names suppliers use for them." />
      <Tabs defaultValue="products">
        <TabsList className="mb-4"><TabsTrigger value="products">Products</TabsTrigger><TabsTrigger value="aliases">Invoice name aliases</TabsTrigger></TabsList>

        <TabsContent value="products">
          <div className="mb-4 flex flex-col gap-3 lg:flex-row">
            <Input placeholder="Search name, SKU, barcode, HSN, brand…" value={search} onChange={(e) => setSearch(e.target.value)} className="lg:max-w-sm" />
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="lg:w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All categories</SelectItem>{categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="lg:w-36"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem></SelectContent>
            </Select>
            <Button className="lg:ml-auto" onClick={openAdd}><Plus className="h-4 w-4" /> Add product</Button>
          </div>

          {q.isLoading ? <TableSkeleton /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !rows.length ? (
            <EmptyState icon={Package} title={q.data?.length ? "No products match" : "No products yet"}
              description={q.data?.length ? "Try a different search or filter." : "Add the items you buy so purchases can be matched to them."}
              action={!q.data?.length && <Button onClick={openAdd}><Plus className="h-4 w-4" /> Add product</Button>} />
          ) : (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader><TableRow><TableHead>Name</TableHead><TableHead className="hidden md:table-cell">Category</TableHead><TableHead className="hidden lg:table-cell">HSN</TableHead><TableHead className="text-right">Purchase rate</TableHead><TableHead className="text-right">GST</TableHead><TableHead className="text-right">Stock</TableHead><TableHead className="w-24" /></TableRow></TableHeader>
                <TableBody>
                  {rows.map((p) => {
                    const low = Number(p.minimum_stock) > 0 && Number(p.current_stock) <= Number(p.minimum_stock);
                    return (
                      <TableRow key={p.id} className={p.active ? "" : "opacity-60"}>
                        <TableCell>
                          <Link to="/products/$productId" params={{ productId: p.id }} className="font-medium hover:underline">{p.name}</Link>
                          {p.sku && <div className="text-xs text-muted-foreground">{p.sku}</div>}
                        </TableCell>
                        <TableCell className="hidden md:table-cell">{p.category ?? "—"}</TableCell>
                        <TableCell className="hidden lg:table-cell">{p.hsn ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatINR(Number(p.purchase_rate))}</TableCell>
                        <TableCell className="text-right">{Number(p.gst_percent)}%</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {Number(p.current_stock)} {p.unit}
                          {low && <Badge variant="destructive" className="ml-2">Low</Badge>}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <Button asChild variant="ghost" size="icon" aria-label="View product"><Link to="/products/$productId" params={{ productId: p.id }}><Eye className="h-4 w-4" /></Link></Button>
                          <Button variant="ghost" size="icon" aria-label="Edit product" onClick={() => { setEditing(p); setFormOpen(true); }}><Pencil className="h-4 w-4" /></Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <div className="border-t px-4 py-2 text-xs text-muted-foreground">{rows.length} of {q.data?.length} products</div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="aliases"><AliasManager /></TabsContent>
      </Tabs>
      <ProductForm open={formOpen} onOpenChange={setFormOpen} product={editing} />
    </div>
  );
}
