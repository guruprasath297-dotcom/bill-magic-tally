import { AlertTriangle, CheckCircle2, CircleHelp } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import type { Database } from "@/integrations/supabase/types";
import { classifyTallySyncDiagnostic, readTallyImportDetails, TALLY_SYNC_DIAGNOSTIC_LABELS, type TallySyncDiagnosticStatus } from "@/lib/tally/sync-diagnostics";

type DiagnosticRow = Database["public"]["Tables"]["tally_purchase_sync_diagnostics"]["Row"];

type Props = {
  diagnostics: DiagnosticRow[];
  queueStatus: string | null;
  legacyResponse: unknown;
  legacyError: string | null;
  legacyAttemptNumber: number | null;
  legacyUpdatedAt: string | null;
};

function statusLabel(status: string) {
  return TALLY_SYNC_DIAGNOSTIC_LABELS[status as TallySyncDiagnosticStatus] ?? TALLY_SYNC_DIAGNOSTIC_LABELS.VERIFICATION_REQUIRED;
}

function statusVariant(status: string): "default" | "destructive" | "outline" {
  if (status === "VOUCHER_CREATED") return "default";
  if (status === "BRIDGE_CONNECTION_FAILED" || status === "TALLY_COMPANY_NOT_FOUND" || status === "XML_IMPORT_FAILED" || status === "SUPPLIER_LEDGER_ERROR" || status === "STOCK_ITEM_ERROR" || status === "UNIT_ERROR") return "destructive";
  return "outline";
}

function importCounters(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const details = value as Record<string, unknown>;
  return [
    ["STATUS", details["status"] ?? "not reported"],
    ["CREATED", details["created"] ?? 0],
    ["ALTERED", details["altered"] ?? 0],
    ["DELETED", details["deleted"] ?? "not reported"],
    ["ERRORS", details["errors"] ?? 0],
    ["CANCELLED", details["cancelled"] ?? 0],
    ["EXCEPTIONS", details["exceptions"] ?? 0],
    ["LASTVCHID", details["last_vchid"] ?? "not reported"],
  ] as const;
}

function SavedDiagnostic({ diagnostic, pending }: { diagnostic: DiagnosticRow; pending: boolean }) {
  const counters = importCounters(diagnostic.import_results);
  const needsRegisterCheck = !pending && diagnostic.status !== "VOUCHER_CREATED";
  return (
    <article className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={pending ? "outline" : statusVariant(diagnostic.status)}>{pending ? "Sync in progress" : statusLabel(diagnostic.status)}</Badge>
          <span className="text-sm font-medium">Attempt {diagnostic.attempt_number}</span>
        </div>
        <time className="text-xs text-muted-foreground" dateTime={diagnostic.requested_at}>{new Date(diagnostic.requested_at).toLocaleString("en-IN")}</time>
      </div>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-xs text-muted-foreground">Bridge</dt><dd>{diagnostic.bridge_name ?? "Unknown"}{diagnostic.bridge_version ? ` · v${diagnostic.bridge_version}` : ""}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Tally target</dt><dd>{diagnostic.tally_host}:{diagnostic.tally_port} · {diagnostic.connection_status}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Target company</dt><dd>{diagnostic.target_company ?? "Not recorded"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Company reported by Bridge</dt><dd>{diagnostic.bridge_active_company ?? "Not reported"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">HTTP response</dt><dd>{diagnostic.http_status ?? "No HTTP response recorded"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Format</dt><dd>{diagnostic.request_format}</dd></div>
      </dl>
      {counters && <div className="grid grid-cols-2 gap-2 rounded bg-muted/50 p-2 text-xs sm:grid-cols-4">{counters.map(([label, value]) => <div key={label}><span className="text-muted-foreground">{label}</span><div className="font-medium">{String(value)}</div></div>)}</div>}
      {pending && <p className="text-sm text-muted-foreground">The Bridge is processing this purchase; its exact request and response will appear when it reports back.</p>}
      {!pending && diagnostic.failure_reason && <p className="text-sm text-destructive">{diagnostic.failure_reason}</p>}
      {diagnostic.response_truncated && <p className="text-sm text-destructive">The saved Tally response is truncated; verify the Purchase Register before retrying.</p>}
      {needsRegisterCheck && <p className="text-sm font-medium">Check TallyPrime’s Purchase Register before retrying. Do not retry until you confirm whether this invoice already exists.</p>}
      <div className="space-y-2">
        <details className="rounded border p-2">
          <summary className="cursor-pointer text-sm font-medium">Exact request sent to TallyPrime</summary>
          {diagnostic.request_payload ? <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{diagnostic.request_payload}</pre> : <p className="mt-2 text-sm text-muted-foreground">The Bridge did not report the outgoing request for this attempt.</p>}
        </details>
        <details className="rounded border p-2">
          <summary className="cursor-pointer text-sm font-medium">Raw TallyPrime response</summary>
          {diagnostic.raw_response ? <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{diagnostic.raw_response}</pre> : <p className="mt-2 text-sm text-muted-foreground">No raw TallyPrime response was recorded.</p>}
        </details>
      </div>
    </article>
  );
}

export function PurchaseSyncDiagnosticPanel({ diagnostics, queueStatus, legacyResponse, legacyError, legacyAttemptNumber, legacyUpdatedAt }: Props) {
  if (!diagnostics.length && queueStatus !== "FAILED") return null;

  if (!diagnostics.length) {
    const rawResponse = typeof legacyResponse === "string" ? legacyResponse : null;
    const status = classifyTallySyncDiagnostic({
      result: "FAILED",
      rawResponse,
      httpStatus: null,
      connectionStatus: rawResponse ? "CONNECTED" : "UNKNOWN",
      failureReason: legacyError,
      responseTruncated: false,
    });
    const details = readTallyImportDetails(rawResponse);
    const counters = importCounters(details);
    return (
      <Alert variant={status === "VERIFICATION_REQUIRED" ? "default" : "destructive"}>
        {status === "VERIFICATION_REQUIRED" ? <CircleHelp className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
        <AlertTitle>Previous Tally attempt: {statusLabel(status)}</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>{legacyAttemptNumber ? `Attempt ${legacyAttemptNumber}${legacyUpdatedAt ? ` · ${new Date(legacyUpdatedAt).toLocaleString("en-IN")}` : ""}. ` : ""}The older attempt did not save its outgoing request XML or HTTP status. Its saved response and import counters are shown here.</p>
          {legacyError && <p>{legacyError}</p>}
          {counters && <p>{counters.map(([label, value]) => `${label}=${String(value)}`).join(" · ")}</p>}
          {status === "VERIFICATION_REQUIRED" && <p className="font-medium">Check TallyPrime’s Purchase Register before retrying; this response does not explain the exception.</p>}
          {rawResponse && <details className="rounded border p-2"><summary className="cursor-pointer font-medium">Raw TallyPrime response</summary><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{rawResponse}</pre></details>}
        </AlertDescription>
      </Alert>
    );
  }

  const latest = diagnostics[0];
  const pending = queueStatus === "READY" || queueStatus === "SYNCING";
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-labelledby="tally-sync-diagnostics-title">
      <div className="flex items-center gap-2">
        {!pending && latest?.status === "VOUCHER_CREATED" ? <CheckCircle2 className="h-5 w-5 text-primary" /> : <AlertTriangle className="h-5 w-5 text-muted-foreground" />}
        <h2 id="tally-sync-diagnostics-title" className="font-semibold">Tally sync diagnostics</h2>
        <Badge variant={pending ? "outline" : latest ? statusVariant(latest.status) : "outline"}>{pending ? "Sync in progress" : latest ? statusLabel(latest.status) : "Verification Required"}</Badge>
      </div>
      <div className="space-y-3">{diagnostics.map((diagnostic) => <SavedDiagnostic key={diagnostic.id} diagnostic={diagnostic} pending={pending} />)}</div>
    </section>
  );
}