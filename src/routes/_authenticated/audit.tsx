import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageHeader } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/audit")({
  head: () => ({
    meta: [
      { title: `Audit Logs — ${APP_NAME}` },
      { name: "description", content: "Who did what and when: uploads, AI reading, edits, confirmations, stock and Tally sync." },
      { property: "og:title", content: `Audit Logs — ${APP_NAME}` },
      { property: "og:description", content: "Complete history of purchase and Tally activity." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Audit,
});

export const ACTION_LABEL: Record<string, string> = {
  BILL_UPLOADED: "Bill Uploaded",
  AI_PROCESSED: "AI Processed",
  AI_PROCESSING_FAILED: "AI Processing Failed",
  PURCHASE_EDITED: "Purchase Edited",
  PURCHASE_CONFIRMED: "Purchase Confirmed",
  STOCK_UPDATED: "Stock Updated",
  TALLY_SYNC_STARTED: "Tally Sync Started",
  TALLY_SYNCED: "Tally Sync Success",
  TALLY_SYNC_FAILED: "Tally Sync Failed",
  TALLY_IMPORT_DIAGNOSED: "Tally Import Details",
  TALLY_RETRY_CONFIRMED_ABSENT: "Tally Retry After Register Check",
  PURCHASE_CANCELLED: "Purchase Cancelled",
  TALLY_BRIDGE_REGISTERED: "Tally Bridge Registered",
  TALLY_BRIDGE_REVOKED: "Tally Bridge Revoked",
};
const PAGE = 50;
const ALL = "__all";

function details(meta: unknown) {
  if (!meta || typeof meta !== "object") return "";
  return Object.entries(meta as Record<string, unknown>)
    .filter(([key, value]) => !["raw_tally_response", "request_inspection", "tally_import_summary", "diagnostic"].includes(key) && value !== null && value !== "" && value !== undefined)
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

function metadataObject(meta: unknown, key: string): Record<string, unknown> | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const value = (meta as Record<string, unknown>)[key];
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function metadataString(meta: unknown, key: string) {
  const value = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>)[key] : null;
  return typeof value === "string" ? value : null;
}

function rawTallyResponse(meta: unknown) {
  return metadataString(meta, "raw_tally_response");
}

function tallySummaryText(meta: unknown) {
  const summary = metadataObject(meta, "tally_import_summary");
  if (!summary) return null;
  const status = typeof summary["status"] === "string" ? summary["status"] : "not reported";
  const count = (key: string) => typeof summary[key] === "number" ? summary[key] : "—";
  const voucher = typeof summary["voucher_number"] === "string" ? summary["voucher_number"] : "—";
  return `STATUS ${status} · CREATED ${count("created")} · ALTERED ${count("altered")} · ERRORS ${count("errors")} · CANCELLED ${count("cancelled")} · EXCEPTIONS ${count("exceptions")} · Voucher ${voucher}`;
}

function tallyLineErrors(meta: unknown) {
  const summary = metadataObject(meta, "tally_import_summary");
  const errors = summary?.["line_errors"];
  return Array.isArray(errors) ? errors.filter((error): error is string => typeof error === "string") : [];
}

function requestInspection(meta: unknown) {
  const request = metadataObject(meta, "request_inspection");
  return request ? Object.entries(request).map(([key, value]) => `${key.replace(/_/g, " ")}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`) : [];
}

function Audit() {
  const [page, setPage] = useState(0);
  const [action, setAction] = useState(ALL);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const { data, isLoading, isError } = useQuery({
    queryKey: ["audit", page, action, from, to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase.from("audit_logs").select("id, created_at, user_id, action, entity_type, entity_id, metadata", { count: "exact" })
        .order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
      if (action !== ALL) q = q.eq("action", action);
      if (from) q = q.gte("created_at", from);
      if (to) q = q.lt("created_at", new Date(new Date(to).getTime() + 86400000).toISOString().slice(0, 10));
      const { data, error, count } = await q;
      if (error) throw error;
      const ids = [...new Set((data ?? []).map((d) => d.user_id).filter(Boolean) as string[])];
      const { data: people } = ids.length ? await supabase.from("profiles").select("id, full_name, email").in("id", ids) : { data: [] };
      const names = new Map((people ?? []).map((p) => [p.id, p.full_name || p.email || "User"]));
      return { rows: (data ?? []).map((d) => ({ ...d, user: d.user_id ? names.get(d.user_id) ?? "User" : "System / Bridge" })), count: count ?? 0 };
    },
  });
  const pages = Math.max(1, Math.ceil((data?.count ?? 0) / PAGE));

  return (
    <div className="space-y-6">
      <PageHeader title="Audit Logs" description="A permanent record of every important action. Entries cannot be edited or deleted." />
      <Card>
        <CardContent className="grid grid-cols-2 gap-3 pt-6 md:grid-cols-4">
          <div className="col-span-2 space-y-1.5 md:col-span-2">
            <Label>Action</Label>
            <Select value={action} onValueChange={(v) => { setAction(v); setPage(0); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value={ALL}>All actions</SelectItem>{Object.entries(ACTION_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5"><Label htmlFor="af">From</Label><Input id="af" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} /></div>
          <div className="space-y-1.5"><Label htmlFor="at">To</Label><Input id="at" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {isError ? <p className="p-6 text-sm text-destructive">Could not load the audit log. Check your internet connection and try again.</p>
            : isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading…</p>
            : data && data.rows.length === 0 ? <p className="p-6 text-sm text-muted-foreground">No entries for these filters.</p> : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>User</TableHead><TableHead>Action</TableHead><TableHead>Entity</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
                <TableBody>
                  {data?.rows.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap text-sm">{new Date(r.created_at).toLocaleString("en-IN")}</TableCell>
                      <TableCell className="text-sm">{r.user}</TableCell>
                      <TableCell><Badge variant={r.action.includes("FAIL") || r.action.includes("CANCEL") || r.action.includes("REVOKED") ? "destructive" : "secondary"}>{ACTION_LABEL[r.action] ?? r.action}</Badge></TableCell>
                      <TableCell className="text-sm">
                        {r.entity_type === "purchase" && r.entity_id ? <Link to="/purchases/$purchaseId" params={{ purchaseId: r.entity_id }} className="underline underline-offset-2">Purchase</Link> : (r.entity_type ?? "—").replace(/_/g, " ")}
                      </TableCell>
                      <TableCell className="max-w-[420px] text-xs text-muted-foreground">
                        <div className="break-words">{details(r.metadata)}</div>
                        {metadataString(r.metadata, "diagnostic") && <p className="mt-1 break-words">{metadataString(r.metadata, "diagnostic")}</p>}
                        {tallySummaryText(r.metadata) && <p className="mt-1 break-words">{tallySummaryText(r.metadata)}</p>}
                        {!!tallyLineErrors(r.metadata).length && <p className="mt-1 break-words text-destructive">Line errors: {tallyLineErrors(r.metadata).join(" · ")}</p>}
                        {!!requestInspection(r.metadata).length && (
                          <details className="mt-2">
                            <summary className="cursor-pointer text-primary">Show voucher fields inspected</summary>
                            <ul className="mt-2 max-h-40 list-disc overflow-auto break-words rounded bg-muted p-3 pl-6 text-[10px]">{requestInspection(r.metadata).map((field) => <li key={field}>{field}</li>)}</ul>
                          </details>
                        )}
                        {rawTallyResponse(r.metadata) && (
                          <details className="mt-2">
                            <summary className="cursor-pointer text-primary">Show raw Tally response</summary>
                            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-[10px]">{rawTallyResponse(r.metadata)}</pre>
                          </details>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">Page {page + 1} of {pages} · {(data?.count ?? 0).toLocaleString("en-IN")} entries</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>
    </div>
  );
}
