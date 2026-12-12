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
type Overview = {
  companyName: string | null;
  companies: string[];
  lastSyncAt: string | null;
  counts: Record<MasterType, number>;
  run: { id: string; status: string; sync_mode: string; error_message: string | null; created_at: string; completed_at: string | null } | null;
};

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
  const [stock, ledgers, units, stockGroups, ledgerGroups, godowns, settings, runs] = await Promise.all([
    supabase.from("tally_stock_items").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_ledgers").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_units").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_stock_groups").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_ledger_groups").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_godowns").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_active", true),
    supabase.from("tally_settings").select("tally_company_name, tally_companies, master_last_sync_at").eq("company_id", companyId).maybeSingle(),
    supabase.from("tally_master_sync_runs").select("id, status, sync_mode, error_message, created_at, completed_at")
      .eq("company_id", companyId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const results = [stock, ledgers, units, stockGroups, ledgerGroups, godowns, settings, runs];
  const failed = results.find((result) => result.error);
  if (failed?.error) throw failed.error;
  return {
    companyName: settings.data?.tally_company_name ?? null,
    companies: Array.isArray(settings.data?.tally_companies)
      ? settings.data.tally_companies.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [],
    lastSyncAt: settings.data?.master_last_sync_at ?? null,
    counts: {
      STOCK_ITEM: stock.count ?? 0, LEDGER: ledgers.count ?? 0, UNIT: units.count ?? 0,
      STOCK_GROUP: stockGroups.count ?? 0, LEDGER_GROUP: ledgerGroups.count ?? 0, GODOWN: godowns.count ?? 0,
    },
    run: runs.data ?? null,
  };
}

const formatDate = (value: string | null) => value ? new Date(value).toLocaleString("en-IN") : "Never";
const statusLabel = (status: string | undefined) => status === "RUNNING" ? "Syncing" : status === "QUEUED" ? "Waiting for Bridge" : status === "FAILED" ? "Failed" : status === "COMPLETED" ? "Up to date" : "Not synced";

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
      toast.success(result.status === "RUNNING" ? "Tally master refresh is already running." : "Tally master refresh queued.");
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
  const failed = data?.run?.status === "FAILED";
  const count = data?.counts[type] ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Database className="h-5 w-5" />Tally Data</CardTitle>
          <CardDescription>{data?.companyName ? `Selected Tally company: ${data.companyName}` : "No TallyPrime company has checked in yet."} · Last refresh {formatDate(data?.lastSyncAt ?? null)}</CardDescription>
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
          <Badge variant={failed ? "destructive" : data?.run?.status === "RUNNING" || data?.run?.status === "QUEUED" ? "secondary" : "outline"}>
            {statusLabel(data?.run?.status)}
          </Badge>
          {canEdit && <Button size="sm" onClick={syncNow} disabled={requesting || !data?.companyName || data?.run?.status === "RUNNING" || data?.run?.status === "QUEUED"}>
            <RefreshCw className={`h-4 w-4 ${requesting || data?.run?.status === "RUNNING" ? "animate-spin" : ""}`} />
            {requesting ? "Queueing…" : "Sync Now"}
          </Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {MASTER_SECTIONS.map((section) => (
            <div key={section.key} className="border-l-2 border-primary/40 pl-3">
              <dt className="text-xs text-muted-foreground">{section.label}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{data?.counts[section.key] ?? "—"}</dd>
            </div>
          ))}
        </dl>

        {failed && data?.run?.error_message && (
          <Alert variant="destructive"><AlertTitle>Master refresh failed</AlertTitle><AlertDescription>{data.run.error_message}</AlertDescription></Alert>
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
          <p className="text-xs text-muted-foreground">{rows.isFetching ? "Loading…" : `${rows.data?.length ?? 0} shown · ${count} active`}</p>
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
                  <TableCell><Badge variant={row.active ? "outline" : "secondary"}>{row.active ? "Current" : "Removed from Tally"}</Badge></TableCell>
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