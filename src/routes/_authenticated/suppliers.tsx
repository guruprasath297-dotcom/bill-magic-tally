import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/suppliers")({
  head: () => ({
    meta: [
      { title: `Suppliers — ${APP_NAME}` },
      { name: "description", content: "Your company's suppliers and their Tally ledger names." },
      { property: "og:title", content: `Suppliers — ${APP_NAME}` },
      { property: "og:description", content: "Your company's suppliers and their Tally ledger names." },
    ],
  }),
  component: Suppliers,
});

function Suppliers() {
  const { data, isLoading } = useQuery({
    queryKey: ["suppliers"],
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("id, name, gstin, phone, state, tally_ledger_name").order("name");
      if (error) throw error;
      return data;
    },
  });
  return (
    <div>
      <PageHeader title="Suppliers" description="Suppliers linked to your purchases." />
      {isLoading ? null : !data?.length ? (
        <EmptyState icon={Truck} title="No suppliers yet" description="Suppliers will be added here as you record purchases." />
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>GSTIN</TableHead><TableHead>Phone</TableHead><TableHead>State</TableHead><TableHead>Tally ledger</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((s) => (
                <TableRow key={s.id}><TableCell className="font-medium">{s.name}</TableCell><TableCell>{s.gstin ?? "—"}</TableCell><TableCell>{s.phone ?? "—"}</TableCell><TableCell>{s.state ?? "—"}</TableCell><TableCell>{s.tally_ledger_name ?? "—"}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
