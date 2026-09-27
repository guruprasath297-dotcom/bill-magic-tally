import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ReceiptText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/purchases/")({
  head: () => ({
    meta: [
      { title: `Purchases — ${APP_NAME}` },
      { name: "description", content: "All purchase invoices for your company." },
      { property: "og:title", content: `Purchases — ${APP_NAME}` },
      { property: "og:description", content: "All purchase invoices for your company." },
    ],
  }),
  component: Purchases,
});

function Purchases() {
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({
    queryKey: ["purchases"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("purchase_invoices")
        .select("id, invoice_number, invoice_date, grand_total, status, tally_status, suppliers(name)")
        .order("invoice_date", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data;
    },
  });

  return (
    <div>
      <PageHeader title="Purchases" description="Every purchase invoice saved for your company." />
      {isLoading ? null : !data?.length ? (
        <EmptyState icon={ReceiptText} title="No purchases yet" description="Purchases you save will be listed here." action={<Button asChild><Link to="/scan">Scan New Bill</Link></Button>} />
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Invoice</TableHead><TableHead>Supplier</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead><TableHead>Tally</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((p) => (
                <TableRow key={p.id} className="cursor-pointer" onClick={() => navigate({ to: "/purchases/$purchaseId", params: { purchaseId: p.id } })}>
                  <TableCell>{p.invoice_date ?? "—"}</TableCell>
                  <TableCell>{p.invoice_number ?? "—"}</TableCell>
                  <TableCell>{(p.suppliers as { name: string } | null)?.name ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatINR(Number(p.grand_total))}</TableCell>
                  <TableCell><Badge variant={p.status === "AI_PROCESSING_FAILED" ? "destructive" : "secondary"}>{p.status.replace(/_/g, " ")}</Badge></TableCell>
                  <TableCell><Badge variant="outline">{p.tally_status}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
