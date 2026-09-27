import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Package } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/products")({
  head: () => ({
    meta: [
      { title: `Products — ${APP_NAME}` },
      { name: "description", content: "Your stock items, rates, GST and current stock." },
      { property: "og:title", content: `Products — ${APP_NAME}` },
      { property: "og:description", content: "Your stock items, rates, GST and current stock." },
    ],
  }),
  component: Products,
});

function Products() {
  const { data, isLoading } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("id, name, hsn, unit, purchase_rate, gst_percent, current_stock").order("name");
      if (error) throw error;
      return data;
    },
  });
  return (
    <div>
      <PageHeader title="Products" description="Stock items used in your purchases." />
      {isLoading ? null : !data?.length ? (
        <EmptyState icon={Package} title="No products yet" description="Products will be added here as you record purchases." />
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>HSN</TableHead><TableHead>Unit</TableHead><TableHead className="text-right">Purchase rate</TableHead><TableHead className="text-right">GST %</TableHead><TableHead className="text-right">Stock</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((p) => (
                <TableRow key={p.id}><TableCell className="font-medium">{p.name}</TableCell><TableCell>{p.hsn ?? "—"}</TableCell><TableCell>{p.unit ?? "—"}</TableCell><TableCell className="text-right tabular-nums">{formatINR(Number(p.purchase_rate))}</TableCell><TableCell className="text-right">{Number(p.gst_percent)}</TableCell><TableCell className="text-right tabular-nums">{Number(p.current_stock)}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
