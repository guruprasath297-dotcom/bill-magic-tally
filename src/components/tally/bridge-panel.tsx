import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Copy, PlugZap, Plus, RefreshCw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { registerTallyBridge, revokeTallyBridge, testTallyConnection } from "@/lib/tally.functions";

const ONLINE_MS = 120000;
const LABEL: Record<string, string> = { CONNECTED: "Connected", DISCONNECTED: "Disconnected", TALLY_NOT_RUNNING: "Tally not running", ERROR: "Error" };
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString("en-IN") : "Never");

export function BridgePanel({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const register = useServerFn(registerTallyBridge);
  const revoke = useServerFn(revokeTallyBridge);
  const test = useServerFn(testTallyConnection);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Office PC");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const { data: bridges = [], refetch, isFetching } = useQuery({
    queryKey: ["tally-bridges", companyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("tally_bridges")
        .select("id, name, token_prefix, computer_name, status, tally_running, tally_company, tally_version, bridge_version, last_error, last_heartbeat_at")
        .is("revoked_at", null).order("created_at");
      if (error) throw error;
      return data;
    },
  });

  const doRegister = async () => {
    setBusy(true);
    try { const r = await register({ data: { name } }); setToken(r.token); refetch(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not register."); }
    setBusy(false);
  };
  const doRevoke = async (id: string) => {
    try { await revoke({ data: { bridgeId: id } }); toast.success("Bridge revoked. Its token no longer works."); refetch(); qc.invalidateQueries({ queryKey: ["tally"] }); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Could not revoke."); }
  };
  const doTest = async () => {
    setResult(null);
    try { setResult(await test()); } catch { setResult({ ok: false, message: "Could not check the bridge." }); }
  };
  const refresh = () => { refetch(); qc.invalidateQueries({ queryKey: ["tally"] }); };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div><CardTitle>Bridge management</CardTitle><CardDescription>The Windows Tally Bridge runs on the PC with TallyPrime and sends waiting purchases.</CardDescription></div>
        <div className="flex flex-wrap gap-2">
          {canEdit && <Button size="sm" onClick={() => { setToken(null); setOpen(true); }}><Plus className="h-4 w-4" />Register Bridge</Button>}
          <Button size="sm" variant="outline" onClick={doTest}><PlugZap className="h-4 w-4" />Test Bridge</Button>
          <Button size="sm" variant="outline" onClick={refresh} disabled={isFetching}><RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />Refresh Status</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {result && <Alert variant={result.ok ? "default" : "destructive"}><AlertTitle>{result.ok ? "Bridge connected" : "Not connected"}</AlertTitle><AlertDescription>{result.message}</AlertDescription></Alert>}
        {bridges.length === 0 ? <p className="text-sm text-muted-foreground">No bridge registered yet.</p> : bridges.map((b) => {
          const stale = !b.last_heartbeat_at || Date.now() - new Date(b.last_heartbeat_at).getTime() > ONLINE_MS;
          const status = stale ? "DISCONNECTED" : b.status;
          const tone = status === "CONNECTED" ? "bg-primary" : status === "DISCONNECTED" ? "bg-muted-foreground" : "bg-destructive";
          return (
            <div key={b.id} className="rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium"><span className={`h-2.5 w-2.5 rounded-full ${tone}`} />{b.name}<Badge variant={status === "CONNECTED" ? "default" : status === "DISCONNECTED" ? "secondary" : "destructive"}>{LABEL[status]}</Badge></div>
                {canEdit && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild><Button size="sm" variant="ghost" className="text-destructive"><Trash2 className="h-4 w-4" />Revoke Bridge</Button></AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader><AlertDialogTitle>Revoke "{b.name}"?</AlertDialogTitle><AlertDialogDescription>Its token stops working immediately. Any purchase it was sending goes back to waiting.</AlertDialogDescription></AlertDialogHeader>
                      <AlertDialogFooter><AlertDialogCancel>Keep</AlertDialogCancel><AlertDialogAction onClick={() => doRevoke(b.id)}>Revoke</AlertDialogAction></AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-3">
                {[["Computer name", b.computer_name ?? "—"], ["Last heartbeat", fmt(b.last_heartbeat_at)], ["Tally status", stale ? "Unknown" : b.tally_running ? "Running" : "Not running"],
                  ["First company reported", b.tally_company ?? "—"], ["Bridge version", b.bridge_version ?? "—"], ["Token", `${b.token_prefix}…`]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="truncate">{v}</dd></div>
                ))}
              </dl>
              {!stale && b.last_error && <p className="mt-2 text-sm text-destructive">{b.last_error}</p>}
            </div>
          );
        })}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{token ? "Copy your bridge token" : "Register a bridge"}</DialogTitle>
            <DialogDescription>{token ? "Paste this into the Windows Tally Bridge. It is shown only once — if you lose it, revoke this bridge and register a new one." : "Give the PC a name you'll recognise."}</DialogDescription>
          </DialogHeader>
          {token ? (
            <div className="flex gap-2"><Input readOnly value={token} className="font-mono text-xs" /><Button variant="outline" onClick={() => { navigator.clipboard.writeText(token); toast.success("Token copied."); }}><Copy className="h-4 w-4" /></Button></div>
          ) : (
            <div className="space-y-1.5"><Label htmlFor="bname">Bridge name</Label><Input id="bname" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></div>
          )}
          <DialogFooter>{token ? <Button onClick={() => { setOpen(false); setToken(null); }}>Done</Button> : <Button onClick={doRegister} disabled={busy || !name.trim()}>{busy ? "Registering…" : "Register"}</Button>}</DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
