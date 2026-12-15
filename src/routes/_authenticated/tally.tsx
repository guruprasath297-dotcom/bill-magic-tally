import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PlugZap, Save, Unplug } from "lucide-react";
import { PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { useMembership } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";
import { retryTallySync, testTallyConnection } from "@/lib/tally.functions";
import { BridgePanel } from "@/components/tally/bridge-panel";
import { TallyMasterDataPanel } from "@/components/tally/tally-master-data-panel";
import { tallyLabel } from "@/lib/tally-status";

export const Route = createFileRoute("/_authenticated/tally")({
  head: () => ({
    meta: [
      { title: `Tally Integration — ${APP_NAME}` },
      { name: "description", content: "TallyPrime connection settings and the purchase sync queue." },
      { property: "og:title", content: `Tally Integration — ${APP_NAME}` },
      { property: "og:description", content: "TallyPrime connection settings and the purchase sync queue." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TallyPage,
});

const MODES = [
  { v: "JSON", l: "JSON" },
  { v: "JSONEX", l: "JSONEx" },
  { v: "XML", l: "XML (fallback)" },
];
const fmt = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN") : "Never");

function TallyPage() {
  const qc = useQueryClient();
  const { data: m } = useMembership();
  const companyId = m?.company?.id;
  const canEdit = !!m?.roles.some((r) => ["SUPER_ADMIN", "ADMIN", "ACCOUNTANT"].includes(r));
  const test = useServerFn(testTallyConnection);
  const retry = useServerFn(retryTallySync);
  const canWrite = !!m?.roles.some((r) => r !== "VIEWER");
  const [retryPurchaseId, setRetryPurchaseId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const doRetry = async (purchaseId: string) => {
    setRetrying(true);
    try {
      await retry({ data: { purchaseId, confirmedNoVoucher: true } });
      toast.success("Sent back to the queue with the same purchase identity.");
      setRetryPurchaseId(null);
      void qc.invalidateQueries({ queryKey: ["tally"] });
    }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not retry."); }
    finally { setRetrying(false); }
  };

  const { data } = useQuery({
    queryKey: ["tally", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const [s, q] = await Promise.all([
        supabase.from("tally_settings").select("*").maybeSingle(),
        supabase.from("tally_sync_queue").select("id, status, attempts, last_error, updated_at, purchase_id, purchase_invoices(invoice_number, grand_total, tally_supplier_ledger_name, suppliers(name))").order("updated_at", { ascending: false }).limit(50),
      ]);
      if (s.error) throw s.error;
      if (q.error) throw q.error;
      return { settings: s.data, queue: q.data ?? [] };
    },
  });

  const [form, setForm] = useState({ connection_mode: "JSON", port: "9000" });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    if (data?.settings) setForm({ connection_mode: data.settings.connection_mode, port: String(data.settings.port) });
  }, [data?.settings]);

  const s = data?.settings;
  const queue = data?.queue ?? [];
  const retryTarget = queue.find((item) => item.purchase_id === retryPurchaseId);
  const retryInvoice = retryTarget?.purchase_invoices as { invoice_number: string | null; suppliers: { name: string } | null } | null;
  const pending = queue.filter((x) => x.status === "READY" || x.status === "SYNCING").length;
  const needsMaster = queue.filter((x) => x.status === "WAITING_FOR_MASTER_RESOLUTION").length;
  const failed = queue.filter((x) => x.status === "FAILED").length;
  const online = !!s?.bridge_last_seen_at && Date.now() - new Date(s.bridge_last_seen_at).getTime() < 120000;

  const save = async () => {
    const port = Number(form.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return toast.error("Enter a port between 1 and 65535.");
    if (!companyId) return;
    setSaving(true);
    const { error } = await supabase.from("tally_settings").upsert({ company_id: companyId, connection_mode: form.connection_mode, port });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Tally settings saved.");
    void qc.invalidateQueries({ queryKey: ["tally"] });
    return undefined;
  };

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try { setResult(await test()); } catch { setResult({ ok: false, message: "Could not check the connection." }); }
    setTesting(false);
  };

  const stat = (label: string, value: React.ReactNode) => (
    <div className="rounded-lg border bg-card p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Tally Integration" description="Confirmed purchases wait here until they are sent to TallyPrime." />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stat("Tally status", online ? <Badge>Bridge online</Badge> : <Badge variant="secondary"><Unplug className="mr-1 h-3 w-3" />Not connected</Badge>)}
        {stat("Connection mode", MODES.find((x) => x.v === (s?.connection_mode ?? "JSON"))?.l)}
        {stat("Tally version", s?.tally_version ?? "Unknown")}
        {stat("Tally port", s?.port ?? 9000)}
        {stat("Company name", s?.tally_company_name ?? "Unknown")}
        {stat("Last sync", fmt(s?.last_sync_at))}
        {stat("Pending sync", pending)}
        {stat("Needs master resolution", needsMaster)}
        {stat("Failed sync", failed)}
      </div>

      {companyId && <BridgePanel companyId={companyId} canEdit={canEdit} />}

      {companyId && <TallyMasterDataPanel companyId={companyId} canEdit={canEdit} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Connection settings</CardTitle><CardDescription>TallyPrime must run on your PC with its port open (default 9000).</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label>Integration mode</Label>
              <Select value={form.connection_mode} onValueChange={(v) => setForm((f) => ({ ...f, connection_mode: v }))} disabled={!canEdit}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{MODES.map((x) => <SelectItem key={x.v} value={x.v}>{x.l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="port">Tally port</Label>
              <Input id="port" inputMode="numeric" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: e.target.value.replace(/\D/g, "") }))} disabled={!canEdit} />
            </div>
            <div className="flex flex-wrap gap-2">
              {canEdit && <Button onClick={save} disabled={saving}><Save className="h-4 w-4" />{saving ? "Saving…" : "Save settings"}</Button>}
              <Button variant="outline" onClick={runTest} disabled={testing}><PlugZap className="h-4 w-4" />{testing ? "Checking…" : "Test Connection"}</Button>
            </div>
            {result && (
              <Alert variant={result.ok ? "default" : "destructive"}>
                <AlertTitle>{result.ok ? "Connected" : "Not connected"}</AlertTitle>
                <AlertDescription>{result.message}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>How sending will work</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>A small Windows Tally Bridge app will run on the PC where TallyPrime is open. It will pick up waiting purchases and add them to Tally.</p>
            <p>Each purchase has a unique key, so the same bill can never be added to Tally twice.</p>
            <p>Register a bridge above, then paste its token into the Windows app. Until a bridge checks in, purchases wait safely in the queue below.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Sync queue</CardTitle><CardDescription>Latest 50 confirmed purchases.</CardDescription></CardHeader>
        <CardContent>
          {queue.length === 0 ? <p className="text-sm text-muted-foreground">No confirmed purchases yet.</p> : (
            <div className="divide-y">
              {queue.map((x) => {
                const p = x.purchase_invoices as { invoice_number: string | null; grand_total: number; tally_supplier_ledger_name: string | null; suppliers: { name: string } | null } | null;
                return (
                  <Link key={x.id} to="/purchases/$purchaseId" params={{ purchaseId: x.purchase_id }} className="flex items-center justify-between gap-3 py-3 hover:bg-muted/40">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p?.invoice_number ?? "Purchase"} · {p?.tally_supplier_ledger_name ?? p?.suppliers?.name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">Attempts {x.attempts}{x.last_error ? ` · ${x.last_error}` : ""}{x.status === "WAITING_FOR_MASTER_RESOLUTION" ? " · Open to resolve" : ""}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {x.status === "FAILED" && canWrite && <Button size="sm" variant="outline" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setRetryPurchaseId(x.purchase_id); }}>Check & retry</Button>}
                      <Badge variant={x.status === "FAILED" ? "destructive" : x.status === "SYNCED" ? "default" : "secondary"}>{tallyLabel(x.status)}</Badge>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
      <AlertDialog open={retryPurchaseId !== null} onOpenChange={(open) => { if (!open && !retrying) setRetryPurchaseId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Check TallyPrime before retrying</AlertDialogTitle>
            <AlertDialogDescription>
              Open TallyPrime’s Purchase Register and check {retryInvoice?.invoice_number ? `invoice ${retryInvoice.invoice_number}` : "this invoice"}{retryInvoice?.suppliers?.name ? ` for ${retryInvoice.suppliers.name}` : ""}. If you find it or are unsure, cancel. Retrying an existing voucher could create a duplicate.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={retrying}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={retrying || !retryPurchaseId} onClick={() => { if (retryPurchaseId) void doRetry(retryPurchaseId); }}>
              {retrying ? "Checking…" : "I checked; retry"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
