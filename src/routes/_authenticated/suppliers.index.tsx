import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, Pencil, Plus, Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { ErrorState, TableSkeleton } from "@/components/state-views";
import { SupplierForm } from "@/components/supplier-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/suppliers/")({
  head: () => ({
    meta: [
      { title: `Suppliers — ${APP_NAME}` },
      { name: "description", content: "Manage your suppliers, GSTINs and Tally ledger names." },
      { property: "og:title", content: `Suppliers — ${APP_NAME}` },
      { property: "og:description", content: "Manage your suppliers, GSTINs and Tally ledger names." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Suppliers,
});

type Supplier = Tables<"suppliers">;

function Suppliers() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [state, setState] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [toggling, setToggling] = useState<Supplier | null>(null);

  const q = useQuery({
    queryKey: ["suppliers"],
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const states = useMemo(() => [...new Set((q.data ?? []).map((s) => s.state).filter(Boolean) as string[])].sort(), [q.data]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((r) =>
      (status === "all" || (status === "active" ? r.active : !r.active)) &&
      (state === "all" || r.state === state) &&
      (!s || [r.name, r.gstin, r.phone, r.email, r.tally_ledger_name].some((v) => v?.toLowerCase().includes(s))),
    );
  }, [q.data, search, status, state]);

  async function confirmToggle() {
    if (!toggling) return;
    const { error } = await supabase.from("suppliers").update({ active: !toggling.active }).eq("id", toggling.id);
    const was = toggling.active;
    setToggling(null);
    if (error) { toast.error(error.message); return; }
    toast.success(was ? "Supplier deactivated." : "Supplier activated.");
    qc.invalidateQueries({ queryKey: ["suppliers"] });
  }

  return (
    <div>
      <PageHeader title="Suppliers" description="Everyone you buy from, with their GST and Tally details."
        action={<Button onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-4 w-4" /> Add supplier</Button>} />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <Input placeholder="Search name, GSTIN, phone…" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-sm" />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="sm:w-40"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem></SelectContent>
        </Select>
        <Select value={state} onValueChange={setState}>
          <SelectTrigger className="sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All states</SelectItem>{states.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {q.isLoading ? <TableSkeleton /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !rows.length ? (
        <EmptyState icon={Truck} title={q.data?.length ? "No suppliers match" : "No suppliers yet"}
          description={q.data?.length ? "Try a different search or filter." : "Add your first supplier to start recording purchases."}
          action={!q.data?.length && <Button onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-4 w-4" /> Add supplier</Button>} />
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>GSTIN</TableHead><TableHead className="hidden md:table-cell">Phone</TableHead><TableHead className="hidden lg:table-cell">State</TableHead><TableHead>Active</TableHead><TableHead className="w-24" /></TableRow></TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.id} className={s.active ? "" : "opacity-60"}>
                  <TableCell className="font-medium"><Link to="/suppliers/$supplierId" params={{ supplierId: s.id }} className="hover:underline">{s.name}</Link></TableCell>
                  <TableCell className="font-mono text-xs">{s.gstin ?? "—"}</TableCell>
                  <TableCell className="hidden md:table-cell">{s.phone ?? "—"}</TableCell>
                  <TableCell className="hidden lg:table-cell">{s.state ?? "—"}</TableCell>
                  <TableCell><Switch checked={s.active} onCheckedChange={() => setToggling(s)} aria-label="Toggle active" /></TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button asChild variant="ghost" size="icon" aria-label="View supplier"><Link to="/suppliers/$supplierId" params={{ supplierId: s.id }}><Eye className="h-4 w-4" /></Link></Button>
                    <Button variant="ghost" size="icon" aria-label="Edit supplier" onClick={() => { setEditing(s); setFormOpen(true); }}><Pencil className="h-4 w-4" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="border-t px-4 py-2 text-xs text-muted-foreground">{rows.length} of {q.data?.length} suppliers · <Badge variant="outline">{q.data?.filter((x) => x.active).length} active</Badge></div>
        </div>
      )}

      <SupplierForm open={formOpen} onOpenChange={setFormOpen} supplier={editing} />
      <AlertDialog open={!!toggling} onOpenChange={(o) => !o && setToggling(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{toggling?.active ? "Deactivate" : "Activate"} {toggling?.name}?</AlertDialogTitle>
            <AlertDialogDescription>{toggling?.active ? "Inactive suppliers stay in your records but won't be offered for new purchases." : "This supplier will be available for new purchases again."}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={confirmToggle}>{toggling?.active ? "Deactivate" : "Activate"}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
