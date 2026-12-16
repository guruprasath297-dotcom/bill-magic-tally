import { createHash, randomBytes } from "crypto";
import { z } from "zod";
import { preparePurchasePayload } from "./index";
import { applyTallyStockUnitMappings, loadPurchaseInput } from "./load";
import { parseImportResponse, verifyBridgeReportedResult } from "./responseParser";
import { classifyTallySyncDiagnostic, readTallyImportDetails } from "./sync-diagnostics";
import { DEFAULT_LEDGERS } from "./voucherBuilder";
import type { TallyMode } from "./types";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newBridgeToken = () => `tb_${randomBytes(32).toString("hex")}`;

const STALE_LOCK_MS = 10 * 60 * 1000;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

async function loadPurchaseWithTallyUnits(sb: Awaited<ReturnType<typeof admin>>, companyId: string, purchaseId: string) {
  const purchase = await loadPurchaseInput(sb, companyId, purchaseId);
  const names = [...new Set(purchase.items.map((item) => item.stockItemName || item.name).filter(Boolean))];
  if (!names.length) return purchase;
  const { data: masters } = await sb.from("tally_stock_items").select("name, base_unit").eq("company_id", companyId).in("name", names).limit(1000);
  return applyTallyStockUnitMappings(purchase, masters ?? []);
}

export type Bridge = {
  id: string;
  company_id: string;
  name: string;
  bridge_version: string | null;
  tally_company: string | null;
};

/** Validates the bearer token: must match an un-revoked bridge. */
export async function authenticateBridge(request: Request): Promise<Bridge | Response> {
  const h = request.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!/^tb_[a-f0-9]{64}$/.test(token)) return json({ error: "Invalid bridge token." }, 401);
  const sb = await admin();
  const { data } = await sb.from("tally_bridges").select("id, company_id, name, bridge_version, tally_company, revoked_at").eq("token_hash", hashToken(token)).maybeSingle();
  if (!data || data.revoked_at) return json({ error: "Invalid or revoked bridge token." }, 401);
  return { id: data.id, company_id: data.company_id, name: data.name, bridge_version: data.bridge_version, tally_company: data.tally_company };
}

async function createPendingPurchaseDiagnostic(
  sb: Awaited<ReturnType<typeof admin>>,
  bridge: Bridge,
  input: {
    companyId: string;
    purchaseId: string;
    queueId: string;
    attemptNumber: number;
    requestFormat: TallyMode;
    tallyPort: number;
    targetCompany: string | null;
    failureReason: string | null;
  },
) {
  const requestedAt = new Date().toISOString();
  const { error } = await sb.from("tally_purchase_sync_diagnostics").upsert({
    company_id: input.companyId,
    purchase_id: input.purchaseId,
    queue_id: input.queueId,
    attempt_number: input.attemptNumber,
    bridge_id: bridge.id,
    bridge_name: bridge.name,
    bridge_version: bridge.bridge_version,
    requested_at: requestedAt,
    tally_host: "127.0.0.1",
    tally_port: input.tallyPort,
    target_company: input.targetCompany,
    bridge_active_company: bridge.tally_company,
    connection_status: "UNKNOWN",
    request_format: input.requestFormat,
    status: "VERIFICATION_REQUIRED",
    failure_reason: input.failureReason,
    updated_at: requestedAt,
  }, { onConflict: "company_id,purchase_id,attempt_number" });
  if (error) console.error("Could not start the Tally purchase diagnostic record", error);
}

const HeartbeatSchema = z.object({
  computer_name: z.string().max(120).optional(),
  bridge_version: z.string().max(40).optional(),
  tally_running: z.boolean(),
  tally_company: z.string().max(200).nullable().optional(),
  tally_companies: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  tally_version: z.string().max(80).nullable().optional(),
  error: z.string().max(1000).nullable().optional(),
});

const ApprovedMasterActionSchema = z.object({
  master_type: z.enum(["STOCK_ITEM", "LEDGER"]),
  master_name: z.string().trim().min(1).max(200),
  parent_group: z.string().trim().min(1).max(200),
  unit: z.string().trim().min(1).max(60).optional(),
  hsn_code: z.string().trim().max(32).optional(),
  description: z.string().trim().max(2000).optional(),
  gst_rate: z.number().min(0).max(100).optional(),
  taxability: z.enum(["Taxable", "Exempt", "Nil Rated", "Non-GST"]).optional(),
  applicable_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  gstin: z.string().trim().max(15).optional(),
  address: z.string().trim().max(250).optional(),
  state: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(40).optional(),
}).superRefine((value, ctx) => {
  if (value.master_type === "STOCK_ITEM" && !value.unit) ctx.addIssue({ code: "custom", path: ["unit"], message: "A Stock Item needs a Tally unit." });
  if (value.master_type === "STOCK_ITEM" && value.parent_group !== "Primary") ctx.addIssue({ code: "custom", path: ["parent_group"], message: "Stock Items must use the verified Primary Stock Group." });
  if (value.master_type === "STOCK_ITEM" && value.gst_rate != null && !value.taxability) ctx.addIssue({ code: "custom", path: ["taxability"], message: "Stock Item GST rate requires taxability." });
  if (value.master_type === "STOCK_ITEM" && value.gst_rate != null && value.taxability !== "Taxable" && value.gst_rate !== 0) ctx.addIssue({ code: "custom", path: ["gst_rate"], message: "Only Taxable items can have a non-zero GST rate." });
});

const MasterResolutionSchema = z.object({
  master_type: z.enum(["STOCK_ITEM", "LEDGER"]),
  status: z.enum(["NOT_FOUND", "CREATE_FAILED"]),
  requested_name: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(2000),
  suggestions: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    unit: z.string().trim().max(60).optional(),
    parent_group: z.string().trim().max(200).optional(),
    gstin: z.string().trim().max(15).optional(),
  })).max(1000).default([]),
});

const MasterCreatedSchema = z.object({
  master_type: z.enum(["STOCK_ITEM", "LEDGER"]),
  name: z.string().trim().min(1).max(200),
  master_name: z.string().trim().min(1).max(200).optional(),
  tally_guid: z.string().trim().max(100).optional(),
  parent: z.string().trim().max(200).optional(),
  parent_group: z.string().trim().max(200).optional(),
  unit: z.string().trim().max(60).optional(),
  hsn_code: z.string().trim().max(32).optional(),
  description: z.string().trim().max(2000).optional(),
  gst_rate: z.number().min(0).max(100).optional(),
  gstin: z.string().trim().max(15).optional(),
});

export async function handleHeartbeat(request: Request) {
  const b = await authenticateBridge(request);
  if (b instanceof Response) return b;
  const parsed = HeartbeatSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid heartbeat body." }, 400);
  const d = parsed.data;
  const status = d.error ? "ERROR" : d.tally_running ? "CONNECTED" : "TALLY_NOT_RUNNING";
  const now = new Date().toISOString();
  const sb = await admin();
  await sb.from("tally_bridges").update({
    status, last_heartbeat_at: now, tally_running: d.tally_running, tally_company: d.tally_company ?? null,
    tally_version: d.tally_version ?? null, computer_name: d.computer_name ?? null, bridge_version: d.bridge_version ?? null, last_error: d.error ?? null,
  }).eq("id", b.id);
  const { data: previousSettings } = await sb.from("tally_settings").select("tally_company_name")
    .eq("company_id", b.company_id).maybeSingle();
  await sb.from("tally_settings").upsert({
    company_id: b.company_id, bridge_last_seen_at: now,
    ...(d.tally_version ? { tally_version: d.tally_version } : {}),
    ...(!previousSettings?.tally_company_name && d.tally_company ? { tally_company_name: d.tally_company } : {}),
    ...(d.tally_companies ? { tally_companies: d.tally_companies } : {}),
  });
  return json({ ok: true, status });
}

/** Returns only this authenticated bridge company's configured Tally port. */
export async function handleBridgeConfig(request: Request) {
  const b = await authenticateBridge(request);
  if (b instanceof Response) return b;
  const sb = await admin();
  const { data: settings } = await sb.from("tally_settings").select("port").eq("company_id", b.company_id).maybeSingle();
  return json({ tally_port: settings?.port ?? 9000 });
}

/** Claims up to `limit` READY jobs (plus its own stale SYNCING jobs) for this bridge's company and returns payloads. */
export async function handleFetchJobs(request: Request) {
  const b = await authenticateBridge(request);
  if (b instanceof Response) return b;
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 10, 1), 25);
  const sb = await admin();
  const [{ data: settings }, { data: ledgerMappingRows }] = await Promise.all([
    sb.from("tally_settings").select("connection_mode, port, tally_company_name").eq("company_id", b.company_id).maybeSingle(),
    sb.from("tally_default_ledger_mappings").select("default_ledger_name, tally_ledger_name").eq("company_id", b.company_id).limit(10),
  ]);
  const ledgerMappings = Object.fromEntries((ledgerMappingRows ?? []).map((row) => [row.default_ledger_name, row.tally_ledger_name]));
  const mode = (settings?.connection_mode ?? "JSON") as TallyMode;
  const stale = new Date(Date.now() - STALE_LOCK_MS).toISOString();
  const { data: rows } = await sb.from("tally_sync_queue").select("id, purchase_id, idempotency_key, attempts, status, bridge_id, locked_at, tally_response")
    .eq("company_id", b.company_id)
    .or(`status.eq.READY,and(status.eq.SYNCING,bridge_id.eq.${b.id},locked_at.lt.${stale})`)
    .order("created_at").limit(limit);

  const jobs = [];
  for (const r of rows ?? []) {
    // Atomic claim: only succeeds if the row is still in the state we read.
    const claim = sb.from("tally_sync_queue").update({ status: "SYNCING", bridge_id: b.id, locked_at: new Date().toISOString(), attempts: r.attempts + 1 })
      .eq("id", r.id).eq("company_id", b.company_id).eq("status", r.status);
    const { data: claimed } = await (r.status === "SYNCING" ? claim.eq("bridge_id", b.id) : claim).select("id").maybeSingle();
    if (!claimed) continue;
    try {
      const input = await loadPurchaseWithTallyUnits(sb, b.company_id, r.purchase_id);
      const prep = preparePurchasePayload(input, mode, settings?.tally_company_name ?? null, ledgerMappings);
      if (!prep.ok) {
        await createPendingPurchaseDiagnostic(sb, b, {
          companyId: b.company_id,
          purchaseId: r.purchase_id,
          queueId: r.id,
          attemptNumber: r.attempts + 1,
          requestFormat: mode,
          tallyPort: settings?.port ?? 9000,
          targetCompany: settings?.tally_company_name ?? null,
          failureReason: `The voucher was not sent to TallyPrime: ${prep.errors.join(" ")}`,
        });
        await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: prep.errors.join(" "), locked_at: null }).eq("id", r.id);
        continue;
      }
      await createPendingPurchaseDiagnostic(sb, b, {
        companyId: b.company_id,
        purchaseId: r.purchase_id,
        queueId: r.id,
        attemptNumber: r.attempts + 1,
        requestFormat: mode,
        tallyPort: settings?.port ?? 9000,
        targetCompany: settings?.tally_company_name ?? null,
        failureReason: "Waiting for the Bridge to report the exact Tally request and response.",
      });
      await sb.from("audit_logs").insert({ company_id: b.company_id, action: "TALLY_SYNC_STARTED", entity_type: "purchase", entity_id: r.purchase_id, metadata: { bridge: b.name, attempt: r.attempts + 1 } });
      jobs.push({
        job_id: r.id, purchase_id: r.purchase_id, idempotency_key: r.idempotency_key, mode,
        attempt_number: r.attempts + 1,
        port: settings?.port ?? 9000, payload: prep.payload, tally_company: settings?.tally_company_name ?? null,
        bridge_active_company: b.tally_company,
        bridge_version: b.bridge_version,
        ...(ApprovedMasterActionSchema.safeParse((r.tally_response as { approved_master_action?: unknown } | null)?.approved_master_action).success
          ? { master_action: ApprovedMasterActionSchema.parse((r.tally_response as { approved_master_action?: unknown }).approved_master_action) }
          : {}),
        supplier_ledger_name: input.supplier.ledgerName || input.supplier.name,
        stock_items: input.items.map((item) => ({ stock_item_name: item.stockItemName || item.name, unit: item.unit })),
      });
    } catch (e) {
      const failureReason = e instanceof Error ? e.message : "Could not prepare voucher.";
      await createPendingPurchaseDiagnostic(sb, b, {
        companyId: b.company_id,
        purchaseId: r.purchase_id,
        queueId: r.id,
        attemptNumber: r.attempts + 1,
        requestFormat: mode,
        tallyPort: settings?.port ?? 9000,
        targetCompany: settings?.tally_company_name ?? null,
        failureReason: `The voucher was not sent to TallyPrime: ${failureReason}`,
      });
      await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: failureReason, locked_at: null }).eq("id", r.id);
    }
  }
  return json({ jobs });
}

const TallyImportSummarySchema = z.object({
  status: z.string().max(40).nullable(),
  created: z.number().int().nonnegative(),
  altered: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  exceptions: z.number().int().nonnegative(),
  line_errors: z.array(z.string().max(2000)).max(200),
  voucher_number: z.string().max(100).nullable(),
  response_truncated: z.boolean().optional(),
});

const TallyDiagnosticSchema = z.object({
  tally_host: z.string().max(100),
  tally_port: z.number().int().min(1).max(65535),
  connection_status: z.enum(["CONNECTED", "FAILED", "UNKNOWN"]),
  request_started_at: z.string().datetime({ offset: true }),
  response_received_at: z.string().datetime({ offset: true }).nullable(),
  http_status: z.number().int().min(100).max(599).nullable(),
  request_payload: z.string().max(2_000_000),
  request_format: z.enum(["XML", "JSON", "JSONEX"]),
  target_company: z.string().max(200).nullable(),
  bridge_active_company: z.string().max(200).nullable(),
  bridge_version: z.string().max(40).nullable(),
  response_truncated: z.boolean(),
});

const ResultSchema = z.object({
  purchase_id: z.string().uuid(),
  idempotency_key: z.string().min(1).max(200),
  attempt_number: z.number().int().positive().optional(),
  result: z.enum(["SUCCESS", "FAILED", "MASTER_NOT_FOUND", "MASTER_CREATE_FAILED"]),
  master_resolution: MasterResolutionSchema.optional(),
  master_created: MasterCreatedSchema.optional(),
  tally_voucher_number: z.string().max(100).nullable().optional(),
  tally_response: z.unknown().optional(),
  tally_import_summary: TallyImportSummarySchema.optional(),
  tally_response_truncated: z.boolean().optional(),
  tally_diagnostic: TallyDiagnosticSchema.optional(),
  error_message: z.string().max(2000).nullable().optional(),
  timestamp: z.string().datetime({ offset: true }),
});

type PurchaseSyncResult = z.infer<typeof ResultSchema>;
type DiagnosticSaveOptions = {
  finalResult: "SUCCESS" | "FAILED";
  failureReason: string | null;
  responseSummary?: PurchaseSyncResult["tally_import_summary"] | null;
  responseTruncated?: boolean;
  statusOverride?: "SUPPLIER_LEDGER_ERROR" | "STOCK_ITEM_ERROR";
  voucherImport?: boolean;
};

/** Saves the purchase-attempt outcome without changing voucher or retry decisions. */
async function savePurchaseSyncDiagnostic(
  sb: Awaited<ReturnType<typeof admin>>,
  bridge: Bridge,
  queue: { id: string; company_id: string; attempts: number },
  result: PurchaseSyncResult,
  options: DiagnosticSaveOptions,
) {
  const isVoucherImport = options.voucherImport !== false;
  const diagnostic = isVoucherImport ? result.tally_diagnostic : undefined;
  const rawResponse = isVoucherImport && typeof result.tally_response === "string" ? result.tally_response : null;
  const truncated = options.responseTruncated === true || diagnostic?.response_truncated === true || result.tally_response_truncated === true || result.tally_import_summary?.response_truncated === true;
  const httpStatus = diagnostic?.http_status ?? null;
  const connectionStatus: "CONNECTED" | "FAILED" | "UNKNOWN" = diagnostic?.connection_status
    ?? (rawResponse ? "CONNECTED" : result.result === "FAILED" ? "FAILED" : "UNKNOWN");
  const failureReason = options.failureReason ?? result.error_message ?? null;
  const [{ data: settings }, { data: purchase }] = await Promise.all([
    sb.from("tally_settings").select("connection_mode, port, tally_company_name").eq("company_id", queue.company_id).maybeSingle(),
    sb.from("purchase_invoices").select("tally_supplier_ledger_name").eq("company_id", queue.company_id).eq("id", result.purchase_id).maybeSingle(),
  ]);
  const detailedImport = readTallyImportDetails(rawResponse);
  const importResults = detailedImport ?? (options.responseSummary ? {
    status: options.responseSummary.status,
    created: options.responseSummary.created,
    altered: options.responseSummary.altered,
    deleted: null,
    errors: options.responseSummary.errors,
    cancelled: options.responseSummary.cancelled,
    exceptions: options.responseSummary.exceptions,
    last_vchid: options.responseSummary.voucher_number,
    line_errors: options.responseSummary.line_errors,
  } : null);
  const status = options.statusOverride ?? classifyTallySyncDiagnostic({
    result: options.finalResult,
    rawResponse,
    httpStatus,
    connectionStatus,
    failureReason,
    responseTruncated: truncated,
    ...(purchase?.tally_supplier_ledger_name !== undefined ? { supplierLedgerName: purchase.tally_supplier_ledger_name } : {}),
  });
  const voucherNumber = detailedImport?.last_vchid
    ?? (result.tally_voucher_number && !/^0+$/.test(result.tally_voucher_number) ? result.tally_voucher_number : null);
  const now = new Date().toISOString();
  const row = {
    company_id: queue.company_id,
    purchase_id: result.purchase_id,
    queue_id: queue.id,
    attempt_number: result.attempt_number ?? queue.attempts,
    bridge_id: bridge.id,
    bridge_name: bridge.name,
    bridge_version: diagnostic?.bridge_version ?? bridge.bridge_version,
    requested_at: diagnostic?.request_started_at ?? now,
    request_started_at: diagnostic?.request_started_at ?? null,
    response_received_at: diagnostic?.response_received_at ?? null,
    completed_at: result.timestamp,
    tally_host: diagnostic?.tally_host ?? "127.0.0.1",
    tally_port: diagnostic?.tally_port ?? settings?.port ?? 9000,
    target_company: diagnostic?.target_company ?? settings?.tally_company_name ?? null,
    bridge_active_company: diagnostic?.bridge_active_company ?? bridge.tally_company,
    connection_status: connectionStatus,
    request_format: diagnostic?.request_format ?? settings?.connection_mode ?? "XML",
    ...(diagnostic ? { request_payload: diagnostic.request_payload } : {}),
    http_status: httpStatus,
    raw_response: rawResponse,
    response_truncated: truncated,
    import_results: importResults as never,
    voucher_number: voucherNumber,
    status,
    failure_reason: failureReason,
    updated_at: now,
  };
  const { error } = await sb.from("tally_purchase_sync_diagnostics").upsert(row, {
    onConflict: "company_id,purchase_id,attempt_number",
  });
  if (error) console.error("Could not save the Tally purchase diagnostic result", error);
}

export async function handleJobResult(request: Request) {
  const b = await authenticateBridge(request);
  if (b instanceof Response) return b;
  const parsed = ResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid result body.", issues: parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message) }, 400);
  const d = parsed.data;
  const sb = await admin();
  const { data: q } = await sb.from("tally_sync_queue").select("id, company_id, status, bridge_id, idempotency_key, attempts, tally_response")
    .eq("purchase_id", d.purchase_id).eq("company_id", b.company_id).maybeSingle();
  // Same 404 for "other company" and "missing" so nothing leaks across companies.
  if (!q) return json({ error: "Job not found." }, 404);
  if (q.idempotency_key !== d.idempotency_key) return json({ error: "Idempotency key does not match." }, 409);
  if (q.status === "SYNCED") return json({ ok: true, already_synced: true });
  if (q.status === "READY" || (d.attempt_number != null && d.attempt_number !== q.attempts)) {
    if (d.attempt_number != null) {
      const staleMasterStatus = d.result === "MASTER_CREATE_FAILED" && d.master_resolution
        ? d.master_resolution.master_type === "LEDGER" ? "SUPPLIER_LEDGER_ERROR" as const : "STOCK_ITEM_ERROR" as const
        : undefined;
      await savePurchaseSyncDiagnostic(sb, b, q, d, {
        finalResult: d.result === "SUCCESS" ? "SUCCESS" : "FAILED",
        failureReason: d.error_message ?? null,
        responseSummary: d.tally_import_summary ?? null,
        ...(d.tally_response_truncated !== undefined ? { responseTruncated: d.tally_response_truncated } : {}),
        ...(staleMasterStatus ? { statusOverride: staleMasterStatus, voucherImport: false } : {}),
      });
    }
    return json({ ok: true, ignored_stale: true });
  }
  if (q.status === "WAITING_FOR_MASTER_RESOLUTION") return json({ ok: true, result: d.result, already_waiting: true });
  if (q.status === "FAILED" && (d.attempt_number == null || d.attempt_number === q.attempts)) return json({ ok: true, result: "FAILED", already_failed: true });
  if (q.status !== "SYNCING" || q.bridge_id !== b.id) return json({ error: "This job is not assigned to this bridge." }, 409);

  if (d.result === "MASTER_NOT_FOUND" || d.result === "MASTER_CREATE_FAILED") {
    if (!d.master_resolution) return json({ error: "The Bridge did not include structured master details." }, 400);
    if ((d.result === "MASTER_NOT_FOUND" && d.master_resolution.status !== "NOT_FOUND") ||
        (d.result === "MASTER_CREATE_FAILED" && d.master_resolution.status !== "CREATE_FAILED")) {
      return json({ error: "The master result status did not match its resolution details." }, 400);
    }
    if (d.master_resolution.status === "NOT_FOUND" && typeof d.tally_response === "string") {
      const parsedResponse = parseImportResponse(d.tally_response);
      if (parsedResponse.created + parsedResponse.altered > 0) {
        return json({ error: "Tally reported a created or altered voucher; inspect its Purchase Register before resolving masters." }, 409);
      }
    }
    if (d.master_created) await cacheCreatedMaster(sb, b.company_id, d.master_created);
    const masterDiagnosticStatus = d.result === "MASTER_CREATE_FAILED"
      ? d.master_resolution.master_type === "LEDGER" ? "SUPPLIER_LEDGER_ERROR" as const : "STOCK_ITEM_ERROR" as const
      : null;
    await savePurchaseSyncDiagnostic(sb, b, q, d, {
      finalResult: "FAILED",
      failureReason: d.error_message ?? d.master_resolution.message,
      ...(masterDiagnosticStatus ? { statusOverride: masterDiagnosticStatus, voucherImport: false } : { voucherImport: true }),
    });
    const source = await resolvePurchaseMasterSource(sb, b.company_id, d.purchase_id, d.master_resolution.master_type, d.master_resolution.requested_name);
    const resolution = {
      ...d.master_resolution,
      purchase_id: d.purchase_id,
      idempotency_key: d.idempotency_key,
      ...source,
    };
    const { data: waiting, error: waitingError } = await sb.from("tally_sync_queue").update({
      status: "WAITING_FOR_MASTER_RESOLUTION", bridge_id: null, locked_at: null,
      last_error: d.error_message ?? d.master_resolution.message,
      tally_response: { master_resolution: resolution, bridge_response: (d.tally_response ?? null) as never },
    }).eq("id", q.id).eq("company_id", b.company_id).eq("status", "SYNCING").eq("bridge_id", b.id).select("id").maybeSingle();
    if (waitingError || !waiting) return json({ error: "The purchase could not be moved to master resolution. Please retry the result." }, 500);
    await sb.from("audit_logs").insert({
      company_id: b.company_id, action: "TALLY_MASTER_RESOLUTION_REQUIRED", entity_type: "purchase", entity_id: d.purchase_id,
      metadata: { master_type: resolution.master_type, requested_name: resolution.requested_name, status: resolution.status },
    });
    return json({ ok: true, result: d.result, error_message: resolution.message });
  }

  if (d.master_created) await cacheCreatedMaster(sb, b.company_id, d.master_created);
  const verified = verifyBridgeReportedResult(d.result, d.tally_response);
  const parsedTallyResponse = verified.parsed;
  const responseTruncated = d.tally_response_truncated === true || d.tally_import_summary?.response_truncated === true;
  const finalResult = responseTruncated ? "FAILED" as const : verified.finalResult;
  const failureMessage = responseTruncated
    ? "The Tally response was truncated, so the import cannot be confirmed. Check TallyPrime's Purchase Register before retrying."
    : verified.errorMessage ?? d.error_message ?? "Tally rejected the voucher.";
  const response = (d.tally_response ?? null) as never;
  const responseSummary = parsedTallyResponse?.summary ?? d.tally_import_summary ?? null;
  const bridgeVoucherNumber = d.tally_voucher_number?.trim() ?? "";
  const voucherNumber = parsedTallyResponse?.voucherNumber ?? (bridgeVoucherNumber && !/^0+$/.test(bridgeVoucherNumber) ? bridgeVoucherNumber : null);
  await savePurchaseSyncDiagnostic(sb, b, q, d, {
    finalResult,
    failureReason: finalResult === "FAILED" ? failureMessage : null,
    responseSummary,
    responseTruncated,
  });
  if (finalResult === "SUCCESS") {
    await sb.from("tally_sync_queue").update({ status: "SYNCED", last_error: null, tally_response: response, synced_at: d.timestamp, locked_at: null }).eq("id", q.id);
    await sb.from("purchase_invoices").update({ tally_voucher_number: voucherNumber, tally_response: response, synced_at: d.timestamp })
      .eq("id", d.purchase_id).eq("company_id", b.company_id);
    await sb.from("tally_settings").upsert({ company_id: b.company_id, last_sync_at: d.timestamp });
  } else {
    await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: failureMessage, tally_response: response, locked_at: null }).eq("id", q.id);
    const { error: invoiceResponseError } = await sb.from("purchase_invoices").update({ tally_response: response })
      .eq("id", d.purchase_id).eq("company_id", b.company_id);
    if (invoiceResponseError) console.error("Could not copy the failed Tally response to the purchase invoice", invoiceResponseError);
  }
  await sb.from("audit_logs").insert({
    company_id: b.company_id, action: finalResult === "SUCCESS" ? "TALLY_SYNCED" : "TALLY_SYNC_FAILED", entity_type: "purchase", entity_id: d.purchase_id,
    metadata: {
      bridge: b.name,
      voucher_number: voucherNumber,
      error: finalResult === "FAILED" ? failureMessage : null,
      ...(responseSummary ? { tally_import_summary: { ...responseSummary, ...(responseTruncated ? { response_truncated: true } : {}) } } : {}),
      ...(typeof d.tally_response === "string" ? { raw_tally_response: d.tally_response } : {}),
      ...(responseTruncated ? { tally_response_truncated: true } : {}),
    },
  });
  return json({ ok: true, result: finalResult, ...(finalResult === "FAILED" ? { error_message: failureMessage } : {}) });
}

function normalizedName(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

async function resolvePurchaseMasterSource(sb: Awaited<ReturnType<typeof admin>>, companyId: string, purchaseId: string, masterType: "STOCK_ITEM" | "LEDGER", requestedName: string) {
  if (masterType === "LEDGER") {
    const [{ data: invoice }, { data: mappings }] = await Promise.all([
      sb.from("purchase_invoices").select("supplier_id, suppliers(name, tally_ledger_name)").eq("id", purchaseId).eq("company_id", companyId).maybeSingle(),
      sb.from("tally_default_ledger_mappings").select("default_ledger_name, tally_ledger_name").eq("company_id", companyId).limit(10),
    ]);
    const supplier = invoice?.suppliers as { name: string | null; tally_ledger_name: string | null } | null;
    const supplierLedger = supplier?.tally_ledger_name || supplier?.name || "";
    if (invoice?.supplier_id && normalizedName(supplierLedger) === normalizedName(requestedName)) {
      return { source_id: invoice.supplier_id, source_kind: "SUPPLIER" as const };
    }
    const defaults = Object.values(DEFAULT_LEDGERS);
    const exactDefault = defaults.find((name) => normalizedName(name) === normalizedName(requestedName));
    const mappedDefaults = (mappings ?? []).filter((row) => normalizedName(row.tally_ledger_name) === normalizedName(requestedName)).map((row) => row.default_ledger_name);
    const defaultNames = [...new Set([...(exactDefault ? [exactDefault] : []), ...mappedDefaults])];
    if (defaultNames.length === 1) return { source_id: null, source_kind: "DEFAULT_LEDGER" as const, source_default_name: defaultNames[0] };
    return { source_id: null, source_kind: "UNKNOWN" as const };
  }
  const { data: items } = await sb.from("purchase_items")
    .select("product_id, raw_product_name, products(name, tally_stock_item_name, company_id)")
    .eq("purchase_id", purchaseId).limit(500);
  const matchingIds = new Set((items ?? []).flatMap((item) => {
    const product = item.products as { name: string | null; tally_stock_item_name: string | null; company_id: string } | null;
    if (!item.product_id || product?.company_id !== companyId) return [];
    const mappedName = product.tally_stock_item_name || product.name || item.raw_product_name || "";
    return normalizedName(mappedName) === normalizedName(requestedName) ? [item.product_id] : [];
  }));
  const sourceId = matchingIds.size === 1 ? [...matchingIds][0] ?? null : null;
  return { source_id: sourceId, source_kind: sourceId ? "STOCK_ITEM" as const : "UNKNOWN" as const };
}

async function cacheCreatedMaster(sb: Awaited<ReturnType<typeof admin>>, companyId: string, master: z.infer<typeof MasterCreatedSchema>) {
  const name = master.master_name || master.name;
  if (master.master_type === "STOCK_ITEM") {
    const { error } = await sb.from("tally_stock_items").upsert({
      company_id: companyId, name, parent_group: master.parent_group || master.parent || null,
      base_unit: master.unit ?? null, hsn_code: master.hsn_code ?? null, gst_rate: master.gst_rate ?? null,
      tally_guid: master.tally_guid ?? null, is_active: true,
      synced_at: new Date().toISOString(),
    }, { onConflict: "company_id,name" });
    if (error) throw new Error("Tally confirmed the Stock Item, but PurchaseFlow could not save its verified details.");
  } else {
    const { error } = await sb.from("tally_ledgers").upsert({
      company_id: companyId, name, parent_group: master.parent_group || master.parent || null,
      tally_guid: master.tally_guid ?? null, is_active: true,
      gstin: master.gstin ?? null, synced_at: new Date().toISOString(),
    }, { onConflict: "company_id,name" });
    if (error) throw new Error("Tally confirmed the Ledger, but PurchaseFlow could not save its verified details.");
  }
}

const MasterActionResultSchema = z.object({
  action_id: z.string().uuid(),
  result: z.enum(["CREATED", "FAILED"]),
  master_created: MasterCreatedSchema.optional(),
  error_message: z.string().trim().max(2000).optional(),
  timestamp: z.string().datetime({ offset: true }),
});

function normalizedMasterName(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** Claims one explicitly approved master action at a time for this company's Bridge. */
export async function handleMasterActionClaim(request: Request) {
  const bridge = await authenticateBridge(request);
  if (bridge instanceof Response) return bridge;
  const sb = await admin();
  const { data: settings, error: settingsError } = await sb.from("tally_settings")
    .select("port, tally_company_name").eq("company_id", bridge.company_id).maybeSingle();
  if (settingsError) return json({ error: "Could not read the selected Tally company." }, 500);
  const companyName = settings?.tally_company_name?.trim();
  if (!companyName) return json({ job: null, reason: "Select a TallyPrime company before creating masters." });

  const staleBefore = new Date(Date.now() - STALE_LOCK_MS).toISOString();
  const { data: processing, error: processingError } = await sb.from("tally_master_action_queue")
    .select("id, claimed_at").eq("company_id", bridge.company_id).eq("status", "PROCESSING").maybeSingle();
  if (processingError) return json({ error: "Could not check the pending Tally master action." }, 500);
  if (processing) {
    if (processing.claimed_at && processing.claimed_at < staleBefore) {
      await sb.from("tally_master_action_queue").update({ status: "QUEUED", bridge_id: null, claimed_at: null })
        .eq("id", processing.id).eq("company_id", bridge.company_id).eq("status", "PROCESSING");
    } else {
      return json({ job: null });
    }
  }

  const { data: queued, error: queuedError } = await sb.from("tally_master_action_queue")
    .select("id, purchase_id, master_type, master_name, master_key, source_company, action, attempts")
    .eq("company_id", bridge.company_id).eq("status", "QUEUED").order("created_at").limit(20);
  if (queuedError) return json({ error: "Could not load approved Tally master requests." }, 500);
  for (const candidate of queued ?? []) {
    const { data: purchase, error: purchaseError } = await sb.from("purchase_invoices")
      .select("status").eq("id", candidate.purchase_id).eq("company_id", bridge.company_id).maybeSingle();
    if (purchaseError) return json({ error: "Could not verify the purchase linked to the Tally master request." }, 500);
    if (!purchase || purchase.status !== "PENDING_REVIEW") {
      await sb.from("tally_master_action_queue").update({ status: "FAILED", last_error: "The bill is no longer under review. No Tally master was created.", completed_at: new Date().toISOString() })
        .eq("id", candidate.id).eq("company_id", bridge.company_id).eq("status", "QUEUED");
      continue;
    }
    if (!candidate.source_company || candidate.source_company !== companyName) {
      await sb.from("tally_master_action_queue").update({ status: "FAILED", last_error: "The selected TallyPrime company changed. No master was created.", completed_at: new Date().toISOString() })
        .eq("id", candidate.id).eq("company_id", bridge.company_id).eq("status", "QUEUED");
      continue;
    }
    const action = ApprovedMasterActionSchema.safeParse(candidate.action);
    const invalidSupplierGroup = action.success && action.data.master_type === "LEDGER" && normalizedMasterName(action.data.parent_group) !== normalizedMasterName("Sundry Creditors");
    const invalidSupplierGstin = action.success && action.data.master_type === "LEDGER" && !!action.data.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(action.data.gstin);
    if (!action.success || action.data.master_type !== candidate.master_type || normalizedMasterName(action.data.master_name) !== candidate.master_key || invalidSupplierGroup || invalidSupplierGstin) {
      await sb.from("tally_master_action_queue").update({ status: "FAILED", last_error: "The saved approval details are invalid; no Tally master was created.", completed_at: new Date().toISOString() })
        .eq("id", candidate.id).eq("company_id", bridge.company_id).eq("status", "QUEUED");
      continue;
    }
    const { data: claimed, error } = await sb.from("tally_master_action_queue").update({
      status: "PROCESSING", bridge_id: bridge.id, claimed_at: new Date().toISOString(), attempts: candidate.attempts + 1,
    }).eq("id", candidate.id).eq("company_id", bridge.company_id).eq("status", "QUEUED")
      .select("id").maybeSingle();
    if (error?.code === "23505") return json({ job: null });
    if (error) return json({ error: "Could not claim the approved Tally master request." }, 500);
    if (!claimed) continue;
    return json({ job: {
      id: candidate.id, purchase_id: candidate.purchase_id, port: settings?.port ?? 9000,
      tally_company: companyName, action: action.data,
    } });
  }
  return json({ job: null });
}

/** Records a result only from the company Bridge holding the active action lease. */
export async function handleMasterActionResult(request: Request) {
  const bridge = await authenticateBridge(request);
  if (bridge instanceof Response) return bridge;
  const parsed = MasterActionResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid Tally master action result." }, 400);
  const result = parsed.data;
  const sb = await admin();
  const { data: action, error: readError } = await sb.from("tally_master_action_queue")
    .select("id, company_id, purchase_id, master_type, master_name, master_key, source_company, action, status, bridge_id")
    .eq("id", result.action_id).eq("company_id", bridge.company_id).maybeSingle();
  if (readError) return json({ error: "Could not verify the Tally master request." }, 500);
  if (!action) return json({ error: "Tally master request not found." }, 404);
  if (action.status === "CREATED") return json({ ok: true, already_created: true });
  if (action.status !== "PROCESSING" || action.bridge_id !== bridge.id) return json({ error: "This Tally master request is not assigned to this Bridge." }, 409);
  const { data: settings } = await sb.from("tally_settings").select("tally_company_name").eq("company_id", bridge.company_id).maybeSingle();
  if (!action.source_company || settings?.tally_company_name?.trim() !== action.source_company) {
    return json({ error: "The selected TallyPrime company changed while the master was being created." }, 409);
  }

  if (result.result === "FAILED") {
    const message = result.error_message?.trim() || "TallyPrime did not confirm the requested master.";
    const { error } = await sb.from("tally_master_action_queue").update({
      status: "FAILED", last_error: message, result: { error_message: message }, completed_at: result.timestamp, claimed_at: null,
    }).eq("id", action.id).eq("company_id", bridge.company_id).eq("status", "PROCESSING").eq("bridge_id", bridge.id);
    if (error) return json({ error: "Could not save the Tally master failure." }, 500);
    return json({ ok: true, result: "FAILED", error_message: message });
  }

  const master = result.master_created;
  if (!master || master.master_type !== action.master_type || normalizedMasterName(master.master_name || master.name) !== action.master_key) {
    return json({ error: "The Bridge did not verify the approved Tally master identity." }, 400);
  }
  const approvedAction = ApprovedMasterActionSchema.safeParse(action.action);
  if (!approvedAction.success) return json({ error: "The saved master approval details are invalid." }, 409);
  const actualParent = master.parent_group || master.parent || "";
  const normalizeDetail = (value: string | null | undefined) => value?.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase() ?? "";
  const detailsMatch = master.master_type === "STOCK_ITEM"
    ? normalizedMasterName(actualParent) === normalizedMasterName("Primary")
      && normalizeDetail(master.unit) === normalizeDetail(approvedAction.data.unit)
      && (!approvedAction.data.hsn_code || normalizeDetail(master.hsn_code) === normalizeDetail(approvedAction.data.hsn_code))
    : normalizedMasterName(actualParent) === normalizedMasterName("Sundry Creditors")
      && (!approvedAction.data.gstin || String(master.gstin ?? "").replace(/\s/g, "").toUpperCase() === approvedAction.data.gstin.replace(/\s/g, "").toUpperCase());
  if (!detailsMatch) return json({ error: "TallyPrime's verified master details did not match the reviewed approval." }, 409);
  try {
    await cacheCreatedMaster(sb, bridge.company_id, master);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not save the verified Tally master." }, 500);
  }
  const { data: updated, error } = await sb.from("tally_master_action_queue").update({
    status: "CREATED", last_error: null, result: { master }, completed_at: result.timestamp, claimed_at: null,
  }).eq("id", action.id).eq("company_id", bridge.company_id).eq("status", "PROCESSING").eq("bridge_id", bridge.id)
    .select("id").maybeSingle();
  if (error || !updated) return json({ error: "The verified master could not be marked complete." }, 500);
  await sb.from("audit_logs").insert({
    company_id: bridge.company_id, action: "TALLY_MASTER_CREATED", entity_type: "tally_master_action", entity_id: action.id,
    metadata: { master_type: action.master_type, master_name: master.master_name || master.name, purchase_id: action.purchase_id },
  });
  return json({ ok: true, result: "CREATED", master_name: master.master_name || master.name });
}
