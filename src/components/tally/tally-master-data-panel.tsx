import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Database, RefreshCw, Search } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { requestTallyMasterSync, selectTallyCompany } from "@/lib/tally.functions";

const MASTER_SECTIONS = [
  { key: "STOCK_ITEM", label: "Stock Items" },
  { key: "LEDGER", label: "Ledgers" },
  { key: "UNIT", label: "Units" },
  { key: "STOCK_GROUP", label: "Stock Groups" },
  { key: "LEDGER_GROUP", label: "Ledger Groups" },
  { key: "GODOWN", label: "Godowns" },
] as const;
type MasterType = (typeof MASTER_SECTIONS)[number]["key"];
type MasterViewRow = { name: string; detail: string | null; metadata: string | null; active: boolean };
type SyncRun = { id: string; status: string; sync_mode: string; counts: unknown; error_message: string | null; created_at: string; started_at: string | null; completed_at: string | null };
type TypeMetrics = { status?: string; count?: number; records_received?: number; records_saved?: number; records_updated?: number; error?: string; last_successful_sync_at?: string };
type Overview = {
  companyName: string | null;
  companies: string[];
  lastSyncAt: string | null;
  counts: Record<MasterType, number>;
  run: SyncRun | null;
  lastSuccessfulRun: SyncRun | null;
  lastFailedRun: SyncRun | null;
};

function readTypeMetrics(run: SyncRun | null | undefined, type: MasterType): TypeMetrics | null {
  if (!run?.counts || typeof run.counts !== "object" || Array.isArray(run.counts)) return null;
  const value = (run.counts as Record<string, unknown>)[type];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as TypeMetrics;
}

function getTypeFailure(overview: Overview | undefined, type: MasterType) {
  const run = overview?.run?.status === "FAILED" ? overview.run : overview?.lastFailedRun;
  if (!run) return null;
  const metric = readTypeMetrics(run, type);
  const messageMatches = run.error_message?.toLowerCase().includes(type.replaceAll("_", " ").toLowerCase()) ?? false;
  const successfulAt = overview?.lastSuccessfulRun?.completed_at ? Date.parse(overview.lastSuccessfulRun.completed_at) : 0;
  const failedAt = Date.parse(run.created_at);
  if (failedAt <= successfulAt || (metric?.status !== "FAILED" && !messageMatches)) return null;
  return { run, metric };
}

function getTypeStatus(overview: Overview | undefined, type: MasterType) {
  const run = overview?.run;
  const current = readTypeMetrics(run, type);
  if (run?.status === "RUNNING" && !isStaleRun(run)) return "SYNCHRONIZING";
  if (run?.status === "RUNNING" && current?.status === "SYNCHRONIZING") return "FAILED";
  if (getTypeFailure(overview, type)) return "FAILED";
  if (overview?.lastSuccessfulRun?.status === "COMPLETED") return "SYNCHRONIZED";
  return "NOT_SYNCHRONIZED";
}

function getTypeDisplayMetrics(overview: Overview | undefined, type: MasterType) {
  const run = overview?.run;
  const attempt = readTypeMetrics(run, type);
  const failure = getTypeFailure(overview, type);
  const failedAttempt = !!failure || (run?.status === "RUNNING" && isStaleRun(run) && attempt?.status === "SYNCHRONIZING");
  const successfulRun = run?.status === "COMPLETED" ? run : overview?.lastSuccessfulRun;
  const successful = readTypeMetrics(successfulRun, type);
  return {
    received: failedAttempt ? failure?.metric?.records_received ?? attempt?.records_received ?? null : successful?.records_received ?? successful?.count ?? null,
    saved: failedAttempt ? 0 : successful?.records_saved ?? null,
    updated: failedAttempt ? 0 : successful?.records_updated ?? null,
    lastSuccessfulAt: successful?.last_successful_sync_at ?? successfulRun?.completed_at ?? null,
    error: failedAttempt ? failure?.metric?.error ?? failure?.run.error_message ?? attempt?.error ?? run?.error_message ?? "This refresh stopped before its exports were confirmed." : null,
    attemptedReceived: run?.status === "RUNNING" && !isStaleRun(run) ? attempt?.records_received ?? 0 : null,
    receivedLabel: failedAttempt ? "Received (failed)" : "Received",
  };
}

async function loadMasterRows(companyId: string, type: MasterType, search: string): Promise<MasterViewRow[]> {
  const pattern = search.trim() ? `%${search.trim()}%` : "%";
  if (type === "STOCK_ITEM") {
    const { data, error } = await supabase.from("tally_stock_items").select("name, base_unit, parent_group, hsn_code, gst_rate, is_active")
      .eq("company_id", companyId).ilike("name", pattern).order("is_active", { ascending: false }).order("name").limit(100);
    if (error) throw error;
    return (data ?? []).map((row) => ({ name: row.name, detail: row.base_unit, metadata: [row.parent_group, row.hsn_code ? `HSN ${row.hsn_code}` : null, row.gst_rate == null ? null : `GST ${row.gst_rate}%`].filter(Boolean).join(" · ") || null, active: row.is_active }));
  }
  if (type === "LEDGER") {
    const { data, error } = await supabase.from("tally_ledgers").select("name, parent_group, gstin, is_active")
      .eq("company_id", companyId).ilike("name", pattern).order("is_active", { ascending: false }).order("name").limit(100);
    if (error) throw error;
    return (data ?? []).map((row) => ({ name: row.name, detail: row.parent_group, metadata: row.gstin ? `GSTIN ${row.gstin}` : null, active: row.is_active }));
  }
  if (type === "UNIT") {
    const { data, error } = await supabase.from("tally_units").select("symbol, formal_name, decimal_places, is_active")
      .eq("company_id", companyId).ilike("symbol", pattern).order("is_active", { ascending: false }).order("symbol").limit(100);
    if (error) throw error;
    return (data ?? []).map((row) => ({ name: row.symbol, detail: row.formal_name, metadata: `${row.decimal_places} decimal places`, active: row.is_active }));
  }
  if (type === "STOCK_GROUP") {
    const { data, error } = await supabase.from("tally_stock_groups").select("name, parent_group, is_active")
      .eq("company_id", companyId).ilike("name", pattern).order("is_active", { ascending: false }).order("name").limit(100);
    if (error) throw error;
    return (data ?? []).map((row) => ({ name: row.name, detail: row.parent_group, metadata: null, active: row.is_active }));
  }
  if (type === "LEDGER_GROUP") {
    const { data, error } = await supabase.from("tally_ledger_groups").select("name, parent_group, is_active")
      .eq("company_id", companyId).ilike("name", pattern).order("is_active", { ascending: false }).order("name").limit(100);
    if (error) throw error;
    return (data ?? []).map((row) => ({ name: row.name, detail: row.parent_group, metadata: null, active: row.is_active }));
  }
  const { data, error } = await supabase.from("tally_godowns").select("name, parent_group, is_active")
    .eq("company_id", companyId).ilike("name", pattern).order("is_active", { ascending: false }).order("name").limit(100);
  if (error) throw error;
  return (data ?? []).map((row) => ({ name: row.name, detail: row.parent_group, metadata: null, active: row.is_active }));
}

async function loadOverview(companyId: string): Promise<Overview> {
  const [stock, ledgers, units, stockGroups, ledgerGroups, godowns, settings, runs, lastSuccessful, lastFailed] = await Promise.all([
    supabase.from("tally_stock_items").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_ledgers").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_units").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_stock_groups").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_ledger_groups").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_godowns").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_settings").select("tally_company_name, tally_companies").eq("company_id", companyId).maybeSingle(),
    supabase.from("tally_master_sync_runs").select("id, status, sync_mode, counts, error_message, created_at, started_at, completed_at")
      .eq("company_id", companyId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("tally_master_sync_runs").select("id, status, sync_mode, counts, error_message, created_at, started_at, completed_at")
      .eq("company_id", companyId).eq("status", "COMPLETED").order("completed_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("tally_master_sync_runs").select("id, status, sync_mode, counts, error_message, created_at, started_at, completed_at")
      .eq("company_id", companyId).eq("status", "FAILED").order("completed_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const results = [stock, ledgers, units, stockGroups, ledgerGroups, godowns, settings, runs, lastSuccessful, lastFailed];
  const failed = results.find((result) => result.error);
  if (failed?.error) throw failed.error;
  return {
    companyName: settings.data?.tally_company_name ?? null,
    companies: Array.isArray(settings.data?.tally_companies)
      ? settings.data.tally_companies.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [],
    lastSyncAt: lastSuccessful.data?.completed_at ?? null,
    counts: {
      STOCK_ITEM: stock.count ?? 0, LEDGER: ledgers.count ?? 0, UNIT: units.count ?? 0,
      STOCK_GROUP: stockGroups.count ?? 0, LEDGER_GROUP: ledgerGroups.count ?? 0, GODOWN: godowns.count ?? 0,
    },
    run: runs.data ?? null,
    lastSuccessfulRun: lastSuccessful.data ?? null,
    lastFailedRun: lastFailed.data ?? null,
  };
}

const formatDate = (value: string | null) => value ? new Date(value).toLocaleString("en-IN") : "Never";
const statusLabel = (status: string | undefined) => status === "RUNNING" ? "Syncing" : status === "QUEUED" ? "Waiting for Bridge" : status === "FAILED" ? "Failed" : status === "COMPLETED" ? "Synchronized" : "Not synced";
const typeStatusLabel = (status: string) => status === "SYNCHRONIZING" ? "Synchronizing" : status === "SYNCHRONIZED" ? "Synchronized" : status === "FAILED" ? "Failed" : "Not synchronized";
const typeStatusVariant = (status: string) => status === "FAILED" ? "destructive" as const : status === "SYNCHRONIZING" ? "secondary" as const : "outline" as const;
const isStaleRun = (run: SyncRun | null | undefined) => {
  if (run?.status !== "RUNNING") return false;
  const startedAt = run.started_at ? Date.parse(run.started_at) : 0;
  return Date.now() - (Number.isFinite(startedAt) ? startedAt : 0) >= 45 * 60 * 1000;
};

export function TallyMasterDataPanel({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const requestSync = useServerFn(requestTallyMasterSync);
  const chooseCompany = useServerFn(selectTallyCompany);
  const [type, setType] = useState<MasterType>("STOCK_ITEM");
  const [search, setSearch] = useState("");
  const [requesting, setRequesting] = useState(false);
  const overview = useQuery({
    queryKey: ["tally-master-overview", companyId],
    queryFn: () => loadOverview(companyId),
    refetchInterval: 8_000,
  });
  const rows = useQuery({
    queryKey: ["tally-master-rows", companyId, type, search],
    queryFn: () => loadMasterRows(companyId, type, search),
    refetchInterval: 10_000,
  });

  const syncNow = async () => {
    setRequesting(true);
    try {
      const result = await requestSync();
      toast.success(result.status === "RUNNING" ? "A Tally master refresh is already running." : "Full Tally master refresh queued.");
      await queryClient.invalidateQueries({ queryKey: ["tally-master-overview", companyId] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not queue a Tally master refresh.");
    } finally {
      setRequesting(false);
    }
  };

  const changeCompany = async (companyName: string) => {
    if (!companyName || companyName === overview.data?.companyName) return;
    try {
      await chooseCompany({ data: { companyName } });
      toast.success(`Tally company changed to ${companyName}. A full master refresh will start when the Bridge is available.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tally-master-overview", companyId] }),
        queryClient.invalidateQueries({ queryKey: ["tally-master-rows", companyId] }),
        queryClient.invalidateQueries({ queryKey: ["tally-stock-options"] }),
        queryClient.invalidateQueries({ queryKey: ["tally-ledger-options"] }),
        queryClient.invalidateQueries({ queryKey: ["tally"] }),
      ]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change the selected Tally company.");
    }
  };

  const data = overview.data;
  const currentSection = MASTER_SECTIONS.find((section) => section.key === type);
  const failed = data?.run?.status === "FAILED" || isStaleRun(data?.run);
  const summaryStatus = isStaleRun(data?.run) ? "FAILED" : data?.run?.status;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Database className="h-5 w-5" />Tally Data</CardTitle>
          <CardDescription>{data?.companyName ? `Selected Tally company: ${data.companyName}` : "No TallyPrime company has checked in yet."} · Last successful sync {formatDate(data?.lastSyncAt ?? null)}</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.companies.length ? (
            <div className="min-w-52">
              <Label className="sr-only" htmlFor="tally-company-select">Selected Tally company</Label>
              <Select value={data.companyName ?? ""} onValueChange={(value) => { void changeCompany(value); }} disabled={!canEdit || data.run?.status === "RUNNING" || data.run?.status === "QUEUED"}>
                <SelectTrigger id="tally-company-select" aria-label="Selected Tally company" className="h-9">
                  <SelectValue placeholder="Choose Tally company" />
                </SelectTrigger>
                <SelectContent>
                  {data.companyName && !data.companies.includes(data.companyName) && <SelectItem value={data.companyName}>{data.companyName} · not reported</SelectItem>}
                  {data.companies.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : <p className="text-xs text-muted-foreground">Start the Bridge with TallyPrime open to load company choices.</p>}
          <Badge variant={failed ? "destructive" : summaryStatus === "RUNNING" || summaryStatus === "QUEUED" ? "secondary" : "outline"}>
            {statusLabel(summaryStatus)}
          </Badge>
          {canEdit && <Button size="sm" onClick={syncNow} disabled={requesting || !data?.companyName || data?.run?.status === "QUEUED" || (data?.run?.status === "RUNNING" && !isStaleRun(data.run))}>
            <RefreshCw className={`h-4 w-4 ${requesting || data?.run?.status === "RUNNING" ? "animate-spin" : ""}`} />
            {requesting ? "Queueing…" : "Sync Now"}
          </Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs font-medium text-muted-foreground">Records saved in PurchaseFlow</p>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          {MASTER_SECTIONS.map((section) => {
            const typeStatus = getTypeStatus(data, section.key);
            const metrics = getTypeDisplayMetrics(data, section.key);
            return (
            <section key={section.key} aria-label={section.label} className="space-y-2 border-l-2 border-primary/40 pl-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{section.label}</h3>
                <Badge variant={typeStatusVariant(typeStatus)}>{typeStatusLabel(typeStatus)}</Badge>
              </div>
              <p className="text-lg font-semibold tabular-nums">{data?.counts[section.key] ?? "—"}</p>
              <p className="text-xs text-muted-foreground">Last successful: {formatDate(metrics.lastSuccessfulAt)}</p>
              <dl className="grid grid-cols-3 gap-2 text-xs">
                <div><dt className="text-muted-foreground">{metrics.receivedLabel}</dt><dd className="mt-0.5 font-medium tabular-nums">{metrics.received ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">New saved</dt><dd className="mt-0.5 font-medium tabular-nums">{metrics.saved ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">Updated</dt><dd className="mt-0.5 font-medium tabular-nums">{metrics.updated ?? "—"}</dd></div>
              </dl>
              {metrics.attemptedReceived !== null && <p className="text-xs text-muted-foreground">This attempt has received {metrics.attemptedReceived}; changes wait for all exports.</p>}
              {metrics.error && <p className="break-words text-xs text-destructive">{metrics.error}</p>}
            </section>
            );
          })}
        </div>

        {failed && data?.run?.error_message && (
          <Alert variant="destructive"><AlertTitle>Master refresh failed</AlertTitle><AlertDescription>{data?.run?.error_message}</AlertDescription></Alert>
        )}
        {isStaleRun(data?.run) && !data?.run?.error_message && (
          <Alert variant="destructive"><AlertTitle>Master refresh stopped</AlertTitle><AlertDescription>The previous refresh did not finish. Use Sync Now to request a fresh full export.</AlertDescription></Alert>
        )}
        {data?.run?.status === "QUEUED" && <p className="text-sm text-muted-foreground">The refresh will start when the Windows Bridge is running.</p>}
        {overview.error && <p className="text-sm text-destructive">Could not load Tally master data.</p>}

        <Tabs value={type} onValueChange={(value) => setType(value as MasterType)}>
          <TabsList className="grid h-auto w-full grid-cols-3 gap-1 sm:grid-cols-6">
            {MASTER_SECTIONS.map((section) => <TabsTrigger key={section.key} value={section.key} className="min-h-9 px-2 text-xs sm:text-sm">{section.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-sm">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-9" aria-label={`Search ${currentSection?.label ?? "Tally masters"}`} placeholder={`Search ${currentSection?.label.toLowerCase() ?? "Tally masters"}…`} value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">{rows.isFetching ? "Loading…" : `${rows.data?.length ?? 0} shown · ${data?.counts[type] ?? 0} saved active`}</p>
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>{currentSection?.label.replace(/s$/, "") ?? "Master"}</TableHead><TableHead>Details</TableHead><TableHead>Tax / group</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {(rows.data ?? []).map((row) => (
                <TableRow key={`${row.name}-${row.active ? "active" : "inactive"}`}>
                  <TableCell className="min-w-48 font-medium">{row.name}</TableCell>
                  <TableCell>{row.detail ?? "—"}</TableCell>
                  <TableCell>{row.metadata ?? "—"}</TableCell>
                  <TableCell><Badge variant={row.active ? "outline" : "secondary"}>{row.active ? "Saved" : "Removed from Tally"}</Badge></TableCell>
                </TableRow>
              ))}
              {!rows.isFetching && !rows.data?.length && <TableRow><TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">No matching {currentSection?.label.toLowerCase() ?? "masters"}.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
        {(rows.data?.length ?? 0) === 100 && <p className="text-xs text-muted-foreground">Showing the first 100; narrow the search to find other records.</p>}
      </CardContent>
    </Card>
  );
}