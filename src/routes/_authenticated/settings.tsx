import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useMembership } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({
    meta: [
      { title: `Settings — ${APP_NAME}` },
      { name: "description", content: "Company details and account settings." },
      { property: "og:title", content: `Settings — ${APP_NAME}` },
      { property: "og:description", content: "Company details and account settings." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const { data: m } = useMembership();
  const qc = useQueryClient();
  const c = m?.company;
  const isAdmin = !!m?.roles.some((r) => r === "SUPER_ADMIN" || r === "ADMIN");
  const [f, setF] = useState({ name: "", business_name: "", gstin: "", address: "", state: "", state_code: "", financial_year: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (c) setF({
      name: c.name, business_name: c.business_name ?? "", gstin: c.gstin ?? "", address: c.address ?? "",
      state: c.state ?? "", state_code: c.state_code ?? "", financial_year: c.financial_year ?? "",
    });
  }, [c]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!c) return;
    setBusy(true);
    const { error } = await supabase.from("companies").update({ ...f, gstin: f.gstin.trim().toUpperCase() || null }).eq("id", c.id);
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Company details saved.");
    qc.invalidateQueries({ queryKey: ["membership"] });
  }

  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" description={isAdmin ? "Update your company details." : "Only admins can change company details."} />
      <form onSubmit={save} className="grid gap-4 rounded-lg border bg-card p-6 sm:grid-cols-2">
        <F label="Company name"><Input required disabled={!isAdmin} value={f.name} onChange={set("name")} /></F>
        <F label="Business / legal name"><Input disabled={!isAdmin} value={f.business_name} onChange={set("business_name")} /></F>
        <F label="GSTIN"><Input maxLength={15} disabled={!isAdmin} value={f.gstin} onChange={set("gstin")} /></F>
        <F label="Financial year"><Input disabled={!isAdmin} value={f.financial_year} onChange={set("financial_year")} /></F>
        <F label="State"><Input disabled={!isAdmin} value={f.state} onChange={set("state")} /></F>
        <F label="State code"><Input maxLength={2} disabled={!isAdmin} value={f.state_code} onChange={set("state_code")} /></F>
        <F label="Address" className="sm:col-span-2"><Textarea rows={3} disabled={!isAdmin} value={f.address} onChange={set("address")} /></F>
        {isAdmin && <div className="sm:col-span-2"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button></div>}
      </form>
      <div className="mt-6 rounded-lg border bg-card p-6 text-sm">
        <div className="font-medium">Your account</div>
        <div className="mt-1 text-muted-foreground">{m?.email} · {m?.roles.join(", ").replace(/_/g, " ")}</div>
      </div>
    </div>
  );
}

function F({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <div className={`space-y-2 ${className ?? ""}`}><Label>{label}</Label>{children}</div>;
}
