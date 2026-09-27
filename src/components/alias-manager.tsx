import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, TableSkeleton } from "@/components/state-views";
import { Field } from "@/components/supplier-form";
import { useMembership } from "@/lib/company";
import { friendlyDbError } from "@/lib/masters";

type Alias = { id: string; alias_name: string; product_id: string; supplier_id: string | null; products: { name: string } | null; suppliers: { name: string } | null };
const ANY = "__any__";

export function AliasManager({ productId }: { productId?: string }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Alias | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleting, setDeleting] = useState<Alias | null>(null);

  const q = useQuery({
    queryKey: ["aliases", productId ?? "all"],
    queryFn: async () => {
      let query = supabase.from("product_aliases").select("id, alias_name, product_id, supplier_id, products(name), suppliers(name)").order("alias_name");
      if (productId) query = query.eq("product_id", productId);
      const { data, error } = await query;
      if (error) throw error;
      return data as unknown as Alias[];
    },
  });

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((a) => !s || a.alias_name.toLowerCase().includes(s) || a.products?.name.toLowerCase().includes(s) || a.suppliers?.name.toLowerCase().includes(s));
  }, [q.data, search]);

  async function confirmDelete() {
    if (!deleting) return;
    const { error } = await supabase.from("product_aliases").delete().eq("id", deleting.id);
    setDeleting(null);
    if (error) { toast.error(error.message); return; }
    toast.success("Alias deleted.");
    qc.invalidateQueries({ queryKey: ["aliases"] });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Input placeholder="Search invoice name, product or supplier…" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-sm" />
        <Button onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-4 w-4" /> Add alias</Button>
      </div>
      {q.isLoading ? <TableSkeleton /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !rows.length ? (
        <EmptyState icon={Tags} title={search ? "No matching aliases" : "No aliases yet"} description="Map the names suppliers print on invoices (e.g. “COKE 500ML”) to your products." />
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow><TableHead>Invoice name</TableHead>{!productId && <TableHead>Mapped product</TableHead>}<TableHead>Supplier</TableHead><TableHead className="w-24" /></TableRow></TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-mono text-sm">{a.alias_name}</TableCell>
                  {!productId && <TableCell>{a.products?.name ?? "—"}</TableCell>}
                  <TableCell>{a.suppliers?.name ?? <span className="text-muted-foreground">Any supplier</span>}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" aria-label="Edit alias" onClick={() => { setEditing(a); setFormOpen(true); }}><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" aria-label="Delete alias" onClick={() => setDeleting(a)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <AliasForm open={formOpen} onOpenChange={setFormOpen} alias={editing} fixedProductId={productId} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this alias?</AlertDialogTitle>
            <AlertDialogDescription>“{deleting?.alias_name}” will no longer be linked to {deleting?.products?.name ?? "its product"}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AliasForm({ open, onOpenChange, alias, fixedProductId }: { open: boolean; onOpenChange: (o: boolean) => void; alias: Alias | null; fixedProductId?: string | undefined }) {
  const { data: m } = useMembership();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [productId, setProductId] = useState("");
  const [supplierId, setSupplierId] = useState(ANY);
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const options = useQuery({
    queryKey: ["alias-options"],
    enabled: open,
    queryFn: async () => {
      const [p, s] = await Promise.all([
        supabase.from("products").select("id, name").eq("active", true).order("name"),
        supabase.from("suppliers").select("id, name").eq("active", true).order("name"),
      ]);
      if (p.error) throw p.error;
      if (s.error) throw s.error;
      return { products: p.data, suppliers: s.data };
    },
  });

  useEffect(() => {
    if (!open) return;
    setErr({});
    setName(alias?.alias_name ?? "");
    setProductId(alias?.product_id ?? fixedProductId ?? "");
    setSupplierId(alias?.supplier_id ?? ANY);
  }, [open, alias, fixedProductId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!name.trim()) errs["name"] = "Invoice name is required.";
    if (!productId) errs["product"] = "Choose a product.";
    setErr(errs);
    if (Object.keys(errs).length || !m?.company) return;
    const row = { alias_name: name.trim(), product_id: productId, supplier_id: supplierId === ANY ? null : supplierId };
    setBusy(true);
    const { error } = alias
      ? await supabase.from("product_aliases").update(row).eq("id", alias.id)
      : await supabase.from("product_aliases").insert({ ...row, company_id: m.company.id });
    setBusy(false);
    const msg = friendlyDbError(error, "This invoice name is already mapped for that supplier.");
    if (msg) { toast.error(msg); return; }
    toast.success(alias ? "Alias updated." : "Alias added.");
    qc.invalidateQueries({ queryKey: ["aliases"] });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>{alias ? "Edit alias" : "Add alias"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Supplier">
            <Select value={supplierId} onValueChange={setSupplierId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Any supplier</SelectItem>
                {options.data?.suppliers.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Name on invoice *" error={err["name"]}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="COKE 500ML" /></Field>
          <Field label="Mapped product *" error={err["product"]}>
            <Select value={productId} onValueChange={setProductId} disabled={!!fixedProductId}>
              <SelectTrigger><SelectValue placeholder={options.isLoading ? "Loading…" : "Choose a product"} /></SelectTrigger>
              <SelectContent>
                {options.data?.products.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {options.data && !options.data.products.length && <p className="text-xs text-muted-foreground">Add a product first.</p>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save alias"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
