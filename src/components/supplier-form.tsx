import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useMembership } from "@/lib/company";
import { GSTIN_REGEX, blankToNull, friendlyDbError } from "@/lib/masters";

type Supplier = Tables<"suppliers">;
const empty = { name: "", gstin: "", phone: "", email: "", address: "", state: "", state_code: "", payment_terms: "", tally_ledger_name: "", active: true };

export function SupplierForm({ open, onOpenChange, supplier }: { open: boolean; onOpenChange: (o: boolean) => void; supplier?: Supplier | null }) {
  const { data: m } = useMembership();
  const qc = useQueryClient();
  const [f, setF] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setF(supplier ? {
      name: supplier.name, gstin: supplier.gstin ?? "", phone: supplier.phone ?? "", email: supplier.email ?? "",
      address: supplier.address ?? "", state: supplier.state ?? "", state_code: supplier.state_code ?? "",
      payment_terms: supplier.payment_terms ?? "", tally_ledger_name: supplier.tally_ledger_name ?? "", active: supplier.active,
    } : empty);
  }, [open, supplier]);

  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const gstin = f.gstin.trim().toUpperCase();
    if (!f.name.trim()) errs["name"] = "Supplier name is required.";
    if (gstin && !GSTIN_REGEX.test(gstin)) errs["gstin"] = "Enter a valid 15-character GSTIN.";
    if (f.email.trim() && !/^\S+@\S+\.\S+$/.test(f.email.trim())) errs["email"] = "Enter a valid email.";
    setErrors(errs);
    if (Object.keys(errs).length || !m?.company) return;

    const row = {
      name: f.name.trim(), gstin: gstin || null, phone: blankToNull(f.phone), email: blankToNull(f.email),
      address: blankToNull(f.address), state: blankToNull(f.state), state_code: blankToNull(f.state_code),
      payment_terms: blankToNull(f.payment_terms), tally_ledger_name: blankToNull(f.tally_ledger_name), active: f.active,
    };
    setBusy(true);
    const { error } = supplier
      ? await supabase.from("suppliers").update(row).eq("id", supplier.id)
      : await supabase.from("suppliers").insert({ ...row, company_id: m.company.id });
    setBusy(false);
    const msg = friendlyDbError(error, "A supplier with this GSTIN already exists in your company.");
    if (msg) {
      if (error?.code === "23505") setErrors({ gstin: msg });
      toast.error(msg);
      return;
    }
    toast.success(supplier ? "Supplier updated." : "Supplier added.");
    qc.invalidateQueries({ queryKey: ["suppliers"] });
    qc.invalidateQueries({ queryKey: ["supplier"] });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{supplier ? "Edit supplier" : "Add supplier"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          <Field label="Supplier name *" error={errors["name"]} className="sm:col-span-2"><Input value={f.name} onChange={set("name")} /></Field>
          <Field label="GSTIN" error={errors["gstin"]}><Input maxLength={15} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} placeholder="33ABCDE1234F1Z5" /></Field>
          <Field label="Phone"><Input value={f.phone} onChange={set("phone")} /></Field>
          <Field label="Email" error={errors["email"]}><Input type="email" value={f.email} onChange={set("email")} /></Field>
          <Field label="Payment terms"><Input value={f.payment_terms} onChange={set("payment_terms")} placeholder="e.g. 30 days" /></Field>
          <Field label="State"><Input value={f.state} onChange={set("state")} /></Field>
          <Field label="State code"><Input maxLength={2} value={f.state_code} onChange={set("state_code")} /></Field>
          <Field label="Address" className="sm:col-span-2"><Textarea rows={2} value={f.address} onChange={set("address")} /></Field>
          <Field label="Tally ledger name" className="sm:col-span-2"><Input value={f.tally_ledger_name} onChange={set("tally_ledger_name")} /></Field>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch id="sup-active" checked={f.active} onCheckedChange={(v) => setF({ ...f, active: v })} />
            <Label htmlFor="sup-active">Active</Label>
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save supplier"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, error, className, children }: { label: string; error?: string | undefined; className?: string; children: React.ReactNode }) {
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label>{label}</Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
