import { useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Check, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resolveTallySyncMaster } from "@/lib/tally.functions";

export type MasterResolution = {
  master_type: "STOCK_ITEM" | "LEDGER";
  status: "NOT_FOUND" | "CREATE_FAILED";
  requested_name: string;
  message: string;
  source_id: string | null;
  source_kind: "STOCK_ITEM" | "SUPPLIER" | "DEFAULT_LEDGER" | "UNKNOWN";
  suggestions: { name: string; unit?: string; parent_group?: string; gstin?: string }[];
};

type StockSource = { unit?: string | null | undefined; hsn?: string | null | undefined; gst_percent?: number | null | undefined } | null;
type SupplierSource = { gstin?: string | null; address?: string | null; state?: string | null; phone?: string | null } | null;

function normalizedName(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function suggestionScore(query: string, candidate: string) {
  const q = normalizedName(query);
  const c = normalizedName(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  const qTokens = new Set(q.split(/\s+/).filter(Boolean));
  const cTokens = new Set(c.split(/\s+/).filter(Boolean));
  const overlap = [...qTokens].filter((token) => cTokens.has(token)).length;
  return overlap / Math.max(qTokens.size, cTokens.size) * 80 + (c.startsWith(q) || q.startsWith(c) ? 20 : 0);
}

export function MasterResolutionPanel({
  purchaseId,
  resolution,
  canResolve,
  stockSource,
  supplierSource,
  onResolved,
}: {
  purchaseId: string;
  resolution: MasterResolution;
  canResolve: boolean;
  stockSource: StockSource;
  supplierSource: SupplierSource;
  onResolved: () => void;
}) {
  const resolve = useServerFn(resolveTallySyncMaster);
  const [mode, setMode] = useState<"choose" | "map" | "create">("choose");
  const [saving, setSaving] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [mapName, setMapName] = useState(resolution.requested_name);
  const [form, setForm] = useState(() => ({
    master_name: resolution.requested_name,
    parent_group: "",
    unit: stockSource?.unit ?? "",
    hsn_code: stockSource?.hsn ?? "",
    gst_rate: stockSource?.gst_percent == null ? "" : String(stockSource.gst_percent),
    taxability: stockSource?.gst_percent === 0 ? "Non-GST" : "Taxable",
    applicable_from: new Date().toISOString().slice(0, 10),
    gstin: supplierSource?.gstin ?? "",
    address: supplierSource?.address ?? "",
    state: supplierSource?.state ?? "",
    phone: supplierSource?.phone ?? "",
  }));
  const title = resolution.master_type === "STOCK_ITEM" ? "Stock Item not found" : "Ledger not found";
  const masterLabel = resolution.master_type === "STOCK_ITEM" ? "Stock Item" : "Ledger";
  const hasSource = Boolean(resolution.source_id) || resolution.source_kind === "DEFAULT_LEDGER";
  const suggestions = useMemo(() => [...resolution.suggestions]
    .map((master) => ({ master, score: suggestionScore(resolution.requested_name, master.name) }))
    .sort((a, b) => b.score - a.score || a.master.name.localeCompare(b.master.name))
    .slice(0, 5), [resolution.requested_name, resolution.suggestions]);

  if (dismissed) return <Button variant="outline" onClick={() => setDismissed(false)}>Resolve {masterLabel} issue</Button>;

  async function submit(action: "MAP_EXISTING" | "CREATE_NEW") {
    if (!hasSource) { toast.error("PurchaseFlow could not identify the supplier or product to map."); return; }
    const masterName = action === "MAP_EXISTING" ? mapName.trim() : form.master_name.trim();
    if (!masterName) { toast.error(`Enter the ${masterLabel.toLowerCase()} name.`); return; }
    if (action === "CREATE_NEW" && !form.parent_group.trim()) { toast.error("Enter the Tally group for the new master."); return; }
    if (action === "CREATE_NEW" && resolution.source_kind === "DEFAULT_LEDGER" && masterName !== resolution.requested_name) { toast.error("For a standard purchase or tax Ledger, keep the requested name or map an existing Ledger."); return; }
    if (action === "CREATE_NEW" && resolution.master_type === "STOCK_ITEM" && !form.unit.trim()) { toast.error("Enter the existing Tally unit for the new Stock Item."); return; }
    const gstRate = form.gst_rate.trim() ? Number(form.gst_rate) : null;
    if (gstRate != null && (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100)) { toast.error("GST rate must be between 0 and 100."); return; }
    if (action === "CREATE_NEW" && resolution.master_type === "STOCK_ITEM" && gstRate != null && form.taxability !== "Taxable" && gstRate !== 0) { toast.error("Only Taxable items can have a non-zero GST rate."); return; }
    setSaving(true);
    try {
      const base = { action, master_type: resolution.master_type, master_name: masterName } as const;
      const resolutionData = action === "MAP_EXISTING" ? base : {
        ...base,
        parent_group: form.parent_group.trim(),
        ...(resolution.master_type === "STOCK_ITEM" ? {
          unit: form.unit.trim(),
          ...(form.hsn_code.trim() ? { hsn_code: form.hsn_code.trim() } : {}),
          ...(gstRate != null ? { gst_rate: gstRate, taxability: form.taxability } : {}),
          ...(gstRate != null || form.hsn_code.trim() ? { applicable_from: form.applicable_from } : {}),
        } : {
          ...(form.gstin.trim() ? { gstin: form.gstin.trim() } : {}),
          ...(form.address.trim() ? { address: form.address.trim() } : {}),
          ...(form.state.trim() ? { state: form.state.trim() } : {}),
          ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
        }),
      };
      await resolve({ data: { purchaseId, resolution: resolutionData } });
      toast.success(action === "CREATE_NEW" ? "Approved master details sent to TallyPrime." : "Mapping saved. Purchase returned to the Tally queue.");
      onResolved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save this master resolution.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 border-y py-5" aria-labelledby="master-resolution-title">
      <Alert variant={resolution.status === "CREATE_FAILED" ? "destructive" : "default"}>
        <AlertTitle id="master-resolution-title">{title}</AlertTitle>
        <AlertDescription className="space-y-1">
          <p>Requested: <strong>{resolution.requested_name}</strong></p>
          <p>{resolution.message}</p>
          <p>The purchase remains pending; no Tally master was created automatically.</p>
          {resolution.source_kind === "DEFAULT_LEDGER" && <p>This company-wide Ledger mapping will be used for future purchases.</p>}
        </AlertDescription>
      </Alert>

      {!canResolve ? <p className="text-sm text-muted-foreground">A company writer can resolve this master.</p> : !hasSource ? (
        <p className="text-sm text-destructive">The related PurchaseFlow product or supplier could not be matched safely. Review the purchase details before resolving.</p>
      ) : mode === "choose" ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setMode("map")}><Search className="h-4 w-4" />Use existing {masterLabel}</Button>
          <Button onClick={() => setMode("create")}><Plus className="h-4 w-4" />Create new {masterLabel}</Button>
          <Button variant="ghost" onClick={() => setDismissed(true)}><X className="h-4 w-4" />Cancel</Button>
        </div>
      ) : mode === "map" ? (
        <div className="space-y-3">
          <div>
            <h3 className="font-medium">Choose an existing Tally {masterLabel}</h3>
            {suggestions.length ? <div className="mt-2 flex flex-wrap gap-2">
              {suggestions.map(({ master }) => <Button key={master.name} type="button" size="sm" variant={mapName === master.name ? "default" : "outline"} onClick={() => setMapName(master.name)}>{master.name}{master.unit ? ` · ${master.unit}` : ""}{master.parent_group ? ` · ${master.parent_group}` : ""}{master.gstin ? ` · ${master.gstin}` : ""}</Button>)}
            </div> : <p className="mt-1 text-sm text-muted-foreground">No similar names were returned by Tally. Enter an existing name exactly as it appears there.</p>}
          </div>
          <div className="max-w-xl space-y-1.5">
            <Label htmlFor={`master-map-${purchaseId}`}>Tally {masterLabel} name</Label>
            <Input id={`master-map-${purchaseId}`} value={mapName} maxLength={200} onChange={(event) => setMapName(event.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void submit("MAP_EXISTING")} disabled={saving}><Check className="h-4 w-4" />{saving ? "Saving…" : "Map and resend purchase"}</Button>
            <Button variant="outline" onClick={() => setMode("choose")} disabled={saving}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5"><Label htmlFor={`master-name-${purchaseId}`}>{masterLabel} name</Label><Input id={`master-name-${purchaseId}`} value={form.master_name} maxLength={200} onChange={(event) => setForm((current) => ({ ...current, master_name: event.target.value }))} /></div>
            <div className="space-y-1.5"><Label htmlFor={`master-parent-${purchaseId}`}>Existing Tally group</Label><Input id={`master-parent-${purchaseId}`} value={form.parent_group} maxLength={200} onChange={(event) => setForm((current) => ({ ...current, parent_group: event.target.value }))} /></div>
            {resolution.master_type === "STOCK_ITEM" ? <>
              <div className="space-y-1.5"><Label htmlFor={`master-unit-${purchaseId}`}>Existing Tally unit</Label><Input id={`master-unit-${purchaseId}`} value={form.unit} maxLength={60} onChange={(event) => setForm((current) => ({ ...current, unit: event.target.value }))} /></div>
              <div className="space-y-1.5"><Label htmlFor={`master-hsn-${purchaseId}`}>HSN code</Label><Input id={`master-hsn-${purchaseId}`} value={form.hsn_code} maxLength={32} onChange={(event) => setForm((current) => ({ ...current, hsn_code: event.target.value }))} /></div>
              <div className="space-y-1.5"><Label htmlFor={`master-gst-${purchaseId}`}>GST rate (%)</Label><Input id={`master-gst-${purchaseId}`} type="number" min="0" max="100" step="0.01" value={form.gst_rate} onChange={(event) => setForm((current) => ({ ...current, gst_rate: event.target.value }))} /></div>
              {form.gst_rate.trim() && <div className="space-y-1.5"><Label>Taxability</Label><Select value={form.taxability} onValueChange={(value) => setForm((current) => ({ ...current, taxability: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="Taxable">Taxable</SelectItem><SelectItem value="Exempt">Exempt</SelectItem><SelectItem value="Nil Rated">Nil Rated</SelectItem><SelectItem value="Non-GST">Non-GST</SelectItem></SelectContent></Select></div>}
              {(form.gst_rate.trim() || form.hsn_code.trim()) && <div className="space-y-1.5"><Label htmlFor={`master-date-${purchaseId}`}>HSN/GST effective from</Label><Input id={`master-date-${purchaseId}`} type="date" value={form.applicable_from} onChange={(event) => setForm((current) => ({ ...current, applicable_from: event.target.value }))} /></div>}
            </> : <>
              <div className="space-y-1.5"><Label htmlFor={`master-gstin-${purchaseId}`}>Supplier GSTIN</Label><Input id={`master-gstin-${purchaseId}`} value={form.gstin} maxLength={15} onChange={(event) => setForm((current) => ({ ...current, gstin: event.target.value.toUpperCase() }))} /></div>
              <div className="space-y-1.5"><Label htmlFor={`master-state-${purchaseId}`}>State</Label><Input id={`master-state-${purchaseId}`} value={form.state} maxLength={100} onChange={(event) => setForm((current) => ({ ...current, state: event.target.value }))} /></div>
              <div className="space-y-1.5"><Label htmlFor={`master-address-${purchaseId}`}>Address</Label><Input id={`master-address-${purchaseId}`} value={form.address} maxLength={250} onChange={(event) => setForm((current) => ({ ...current, address: event.target.value }))} /></div>
              <div className="space-y-1.5"><Label htmlFor={`master-phone-${purchaseId}`}>Phone</Label><Input id={`master-phone-${purchaseId}`} value={form.phone} maxLength={40} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))} /></div>
            </>}
          </div>
          <p className="text-xs text-muted-foreground">The Bridge will not create the group, unit, or opening balance. Confirm that required Tally masters already exist.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void submit("CREATE_NEW")} disabled={saving}><Check className="h-4 w-4" />{saving ? "Sending…" : "Approve and create in Tally"}</Button>
            <Button variant="outline" onClick={() => setMode("choose")} disabled={saving}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}