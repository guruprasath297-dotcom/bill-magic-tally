import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { APP_NAME } from "@/lib/app-config";

function currentFY() {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

export function CompanySetup({ defaultName }: { defaultName: string | null }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    full_name: defaultName ?? "",
    name: "",
    business_name: "",
    gstin: "",
    address: "",
    state: "",
    state_code: "",
    financial_year: currentFY(),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.value });

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.rpc("create_company_for_user", {
      _name: f.name,
      _business_name: f.business_name,
      _gstin: f.gstin,
      _address: f.address,
      _state: f.state,
      _state_code: f.state_code,
      _financial_year: f.financial_year,
      _full_name: f.full_name,
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Company created.");
    qc.invalidateQueries({ queryKey: ["membership"] });
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <p className="text-sm font-medium uppercase tracking-widest text-primary">Welcome to {APP_NAME}</p>
      <h1 className="mt-2 text-3xl font-semibold">Set up your company</h1>
      <p className="mt-1 text-sm text-muted-foreground">These details appear on your records. You can change them later in Settings.</p>
      <form onSubmit={onSubmit} className="mt-8 grid gap-4 rounded-lg border bg-card p-6 sm:grid-cols-2">
        <Field label="Your full name" className="sm:col-span-2"><Input required value={f.full_name} onChange={set("full_name")} /></Field>
        <Field label="Company name"><Input required value={f.name} onChange={set("name")} /></Field>
        <Field label="Business / legal name"><Input value={f.business_name} onChange={set("business_name")} /></Field>
        <Field label="GSTIN"><Input maxLength={15} value={f.gstin} onChange={set("gstin")} placeholder="e.g. 33ABCDE1234F1Z5" /></Field>
        <Field label="Financial year"><Input value={f.financial_year} onChange={set("financial_year")} /></Field>
        <Field label="State"><Input value={f.state} onChange={set("state")} /></Field>
        <Field label="State code"><Input maxLength={2} value={f.state_code} onChange={set("state_code")} placeholder="e.g. 33" /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={3} value={f.address} onChange={set("address")} /></Field>
        <div className="sm:col-span-2"><Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create company"}</Button></div>
      </form>
    </div>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`space-y-2 ${className ?? ""}`}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}
