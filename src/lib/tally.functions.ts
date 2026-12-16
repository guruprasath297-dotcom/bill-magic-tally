import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { idempotencyKey, isBridgeOnline, preparePurchasePayload, type TallyMode } from "./tally";
import { loadPurchaseInput } from "./tally/load";
import { createManualMasterSyncPlan } from "./tally/master-sync-policy";
import { getTallyRetryBlockReason } from "./tally/responseParser";
import { normalizeTallyMasterKey } from "./tally/master-actions";
import { isCurrentTallyMasterSnapshot } from "./tally/master-search";

type Sb = SupabaseClient<Database>;
const STALE_MASTER_SYNC_MS = 45 * 60 * 1000;

async function companyOf(sb: Sb, userId: string) {
  const { data } = await sb.from("profiles").select("company_id").eq("id", userId).maybeSingle();
  if (!data?.company_id) throw new Error("No company found.");
  return data.company_id;
}

async function requireManager(sb: Sb, userId: string) {
  const companyId = await companyOf(sb, userId);
  const { data: ok } = await sb.rpc("has_company_role", { _company: companyId, _roles: ["SUPER_ADMIN", "ADMIN", "ACCOUNTANT"] });
  if (!ok) throw new Error("Only admins or accountants can manage the bridge.");
  return companyId;
}

/** Honest check based on the latest heartbeat from a registered, un-revoked bridge. */
export const testTallyConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const companyId = await companyOf(context.supabase, context.userId);
    const { data: bridges } = await context.supabase.from("tally_bridges")
      .select("name, status, last_heartbeat_at, tally_company, tally_version, last_error").is("revoked_at", null)
      .order("last_heartbeat_at", { ascending: false, nullsFirst: false });
    const { data: settings } = await context.supabase.from("tally_settings").select("tally_company_name").eq("company_id", companyId).maybeSingle();
    const b = bridges?.[0];
    if (!b || !isBridgeOnline({ bridge_last_seen_at: b.last_heartbeat_at })) return { ok: false as const, message: "Windows Tally Bridge is not connected." };
    if (b.status === "ERROR") return { ok: false as const, message: `Bridge "${b.name}" reported an error: ${b.last_error ?? "unknown"}` };
    if (b.status === "TALLY_NOT_RUNNING") return { ok: false as const, message: `Bridge "${b.name}" is online, but TallyPrime is not running.` };
    const selectedCompany = settings?.tally_company_name;
    return { ok: true as const, message: `Bridge "${b.name}" is online and Tally${b.tally_version ? ` (${b.tally_version})` : ""} is responding. Selected Tally company: ${selectedCompany ?? "not selected yet"}.` };
  });

/** Enqueues a company-scoped master refresh for its registered Windows Bridge. */
export const requestTallyMasterSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const companyId = await requireManager(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: settings, error: settingsError } = await supabaseAdmin.from("tally_settings")
      .select("tally_company_name")
      .eq("company_id", companyId).maybeSingle();
    if (settingsError) throw new Error("Could not read Tally settings.");
    if (!settings) throw new Error("Save Tally settings and connect the Windows Bridge before syncing master data.");
    const companyName = settings.tally_company_name?.trim();
    if (!companyName) throw new Error("Start the Windows Bridge with TallyPrime open before syncing master data.");

    const { data: active, error: activeError } = await supabaseAdmin.from("tally_master_sync_runs")
      .select("id, status, sync_mode, started_at, since_alter_id")
      .eq("company_id", companyId).in("status", ["QUEUED", "RUNNING"]).maybeSingle();
    if (activeError) throw new Error("Could not check the current Tally refresh.");

    if (active?.status === "RUNNING") {
      const startedAt = active.started_at ? Date.parse(active.started_at) : 0;
      const age = Date.now() - (Number.isFinite(startedAt) ? startedAt : 0);
      if (age < STALE_MASTER_SYNC_MS) return { runId: active.id, status: active.status, syncMode: active.sync_mode };
      const { error } = await supabaseAdmin.rpc("reset_tally_master_sync", {
        _company: companyId,
        _sync_id: active.id,
        _sync_mode: "FULL",
        _since_alter_id: 0,
      });
      if (error) throw new Error("Could not safely restart the interrupted full Tally refresh.");
      return { runId: active.id, status: "QUEUED", syncMode: "FULL" };
    }

    const manualPlan = createManualMasterSyncPlan();
    if (active?.status === "QUEUED") {
      const { data: queued, error } = await supabaseAdmin.from("tally_master_sync_runs").update({
        sync_mode: manualPlan.syncMode,
        since_alter_id: manualPlan.sinceAlterId,
        counts: {},
        error_message: null,
      }).eq("id", active.id).eq("company_id", companyId).eq("status", "QUEUED")
        .select("id, status, sync_mode").maybeSingle();
      if (error) throw new Error("Could not switch the waiting refresh to a full Tally export.");
      if (queued) return { runId: queued.id, status: queued.status, syncMode: queued.sync_mode };
      const { data: raced } = await supabaseAdmin.from("tally_master_sync_runs")
        .select("id, status, sync_mode").eq("company_id", companyId).in("status", ["QUEUED", "RUNNING"]).maybeSingle();
      if (raced) return { runId: raced.id, status: raced.status, syncMode: raced.sync_mode };
    }

    const { syncMode, sinceAlterId } = manualPlan;
    const { data: run, error } = await supabaseAdmin.from("tally_master_sync_runs").insert({
      company_id: companyId,
      requested_by: context.userId,
      source_company: companyName,
      sync_mode: syncMode,
      status: "QUEUED",
      since_alter_id: sinceAlterId,
    }).select("id, status, sync_mode").maybeSingle();
    if (error?.code === "23505") {
      const { data: raced } = await supabaseAdmin.from("tally_master_sync_runs")
        .select("id, status, sync_mode").eq("company_id", companyId).in("status", ["QUEUED", "RUNNING"]).maybeSingle();
      if (raced) return { runId: raced.id, status: raced.status, syncMode: raced.sync_mode };
    }
    if (error || !run) throw new Error("Could not queue Tally master synchronization.");
    await supabaseAdmin.from("audit_logs").insert({
      company_id: companyId, user_id: context.userId, action: "TALLY_MASTER_SYNC_REQUESTED",
      entity_type: "tally_master_sync", entity_id: run.id, metadata: { sync_mode: syncMode, company: companyName },
    });
    return { runId: run.id, status: run.status, syncMode: run.sync_mode };
  });

/** Changes the Tally source only when no sync or unsynced purchase can be redirected. */
export const selectTallyCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ companyName: z.string().trim().min(1).max(200) }).parse(d))
  .handler(async ({ data, context }) => {
    const companyId = await requireManager(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: switched, error } = await supabaseAdmin.rpc("switch_tally_master_company", {
      _company_id: companyId,
      _user_id: context.userId,
      _company_name: data.companyName,
    });
    if (error || !switched) throw new Error(error?.message ?? "Could not change the selected Tally company.");
    return { companyName: data.companyName };
  });

/** Creates a bridge and returns its token ONCE. Only the hash is stored. */
export const registerTallyBridge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ name: z.string().trim().min(1).max(80) }).parse(d))
  .handler(async ({ data, context }) => {
    const companyId = await requireManager(context.supabase, context.userId);
    const { hashToken, newBridgeToken } = await import("./tally/bridge.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const token = newBridgeToken();
    const { data: row, error } = await supabaseAdmin.from("tally_bridges")
      .insert({ company_id: companyId, name: data.name, token_hash: hashToken(token), token_prefix: token.slice(0, 10), created_by: context.userId })
      .select("id").single();
    if (error || !row) throw new Error("Could not register the bridge.");
    await supabaseAdmin.from("audit_logs").insert({ company_id: companyId, user_id: context.userId, action: "TALLY_BRIDGE_REGISTERED", entity_type: "tally_bridge", entity_id: row.id, metadata: { name: data.name } });
    return { id: row.id, token };
  });

export const revokeTallyBridge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ bridgeId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const companyId = await requireManager(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row } = await supabaseAdmin.from("tally_bridges").update({ revoked_at: new Date().toISOString(), status: "DISCONNECTED" })
      .eq("id", data.bridgeId).eq("company_id", companyId).is("revoked_at", null).select("id").maybeSingle();
    if (!row) throw new Error("Bridge not found.");
    await supabaseAdmin.from("tally_sync_queue").update({ status: "READY", bridge_id: null, locked_at: null }).eq("bridge_id", data.bridgeId).eq("status", "SYNCING");
    await supabaseAdmin.from("tally_master_sync_runs").update({ status: "FAILED", completed_at: new Date().toISOString(), error_message: "The Windows Bridge was revoked during master synchronization." })
      .eq("bridge_id", data.bridgeId).eq("company_id", companyId).eq("status", "RUNNING");
    await supabaseAdmin.from("audit_logs").insert({ company_id: companyId, user_id: context.userId, action: "TALLY_BRIDGE_REVOKED", entity_type: "tally_bridge", entity_id: data.bridgeId, metadata: {} });
    return { ok: true };
  });

/** Puts a FAILED job back to READY so the bridge picks it up again. */
export const retryTallySync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid(), confirmedNoVoucher: z.literal(true) }).parse(d))
  .handler(async ({ data, context }) => {
    const companyId = await companyOf(context.supabase, context.userId);
    const { data: previous, error: readError } = await context.supabase.from("tally_sync_queue")
      .select("id, status, idempotency_key, tally_response")
      .eq("purchase_id", data.purchaseId).eq("company_id", companyId).maybeSingle();
    if (readError || !previous || previous.status !== "FAILED") throw new Error("Only failed purchases can be retried.");
    const retryBlock = getTallyRetryBlockReason(previous.tally_response, data.confirmedNoVoucher);
    if (retryBlock) throw new Error(retryBlock);
    const { data: row, error } = await context.supabase.from("tally_sync_queue")
      .update({ status: "READY", last_error: null, bridge_id: null, locked_at: null })
      .eq("id", previous.id).eq("company_id", companyId).eq("status", "FAILED").select("id").maybeSingle();
    if (error || !row) throw new Error("Could not safely return this failed purchase to the queue.");
    const { error: auditError } = await context.supabase.from("audit_logs").insert({
      company_id: companyId,
      user_id: context.userId,
      action: "TALLY_RETRY_CONFIRMED_ABSENT",
      entity_type: "purchase",
      entity_id: data.purchaseId,
      metadata: { confirmed_no_voucher_in_purchase_register: true, idempotency_key: previous.idempotency_key },
    });
    if (auditError) console.error("Could not record the Tally retry confirmation", auditError);
    return { ok: true };
  });

const TallyMasterResolutionInput = z.object({
  action: z.enum(["MAP_EXISTING", "CREATE_NEW"]),
  master_type: z.enum(["STOCK_ITEM", "LEDGER"]),
  master_name: z.string().trim().min(1).max(200),
  parent_group: z.string().trim().max(200).optional(),
  unit: z.string().trim().max(60).optional(),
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
  if (value.action !== "CREATE_NEW") return;
  if (value.master_type === "LEDGER" && !value.parent_group) ctx.addIssue({ code: "custom", path: ["parent_group"], message: "Enter the Tally group." });
  if (value.master_type === "STOCK_ITEM" && value.parent_group !== "Primary") ctx.addIssue({ code: "custom", path: ["parent_group"], message: "Stock Items use the verified Primary Stock Group." });
  if (value.master_type === "STOCK_ITEM" && !value.unit) ctx.addIssue({ code: "custom", path: ["unit"], message: "Enter the unit shown on the purchase bill." });
  if (value.master_type === "STOCK_ITEM" && value.gst_rate != null && !value.taxability) ctx.addIssue({ code: "custom", path: ["taxability"], message: "Choose the Stock Item's taxability." });
  if (value.master_type === "STOCK_ITEM" && value.gst_rate != null && value.taxability !== "Taxable" && value.gst_rate !== 0) ctx.addIssue({ code: "custom", path: ["gst_rate"], message: "Only Taxable items can have a non-zero GST rate." });
});

/** Applies an authorized mapping or explicit master-creation request and requeues the same purchase. */
export const resolveTallySyncMaster = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid(), resolution: TallyMasterResolutionInput }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: ok, error } = await context.supabase.rpc("resolve_tally_sync_master", {
      _purchase: data.purchaseId,
      _resolution: data.resolution,
    });
    if (error || !ok) throw new Error(error?.message ?? "Could not save the Tally master resolution.");
    return { ok: true };
  });

const PurchaseMasterCreationInput = z.discriminatedUnion("master_type", [
  z.object({
    master_type: z.literal("STOCK_ITEM"),
    master_name: z.string().trim().min(1).max(200),
    parent_group: z.literal("Primary"),
    unit: z.string().trim().min(1).max(60),
    hsn_code: z.string().trim().max(32).optional(),
    description: z.string().trim().max(2000).optional(),
  }),
  z.object({
    master_type: z.literal("LEDGER"),
    master_name: z.string().trim().min(1).max(200),
    parent_group: z.literal("Sundry Creditors"),
    gstin: z.string().trim().toUpperCase().max(15).regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i).optional(),
    address: z.string().trim().max(250).optional(),
    state: z.string().trim().max(100).optional(),
    phone: z.string().trim().max(40).optional(),
  }),
]);

/** Queues an explicitly reviewed Tally master creation; the purchase remains in review until verified. */
export const requestTallyMasterCreation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    purchaseId: z.string().uuid(),
    action: PurchaseMasterCreationInput,
  }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const companyId = await companyOf(sb, context.userId);
    const [purchaseResult, settingsResult, snapshotResult] = await Promise.all([
      sb.from("purchase_invoices").select("id, status").eq("id", data.purchaseId).eq("company_id", companyId).maybeSingle(),
      sb.from("tally_settings").select("tally_company_name").eq("company_id", companyId).maybeSingle(),
      sb.from("tally_master_sync_runs").select("source_company").eq("company_id", companyId).eq("status", "COMPLETED").order("completed_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (purchaseResult.error || !purchaseResult.data) throw new Error("This purchase could not be found in your company.");
    if (purchaseResult.data.status !== "PENDING_REVIEW") throw new Error("Tally masters can only be created while the bill is under review.");
    if (settingsResult.error || snapshotResult.error) throw new Error("Could not verify the selected TallyPrime company.");
    const selectedCompany = settingsResult.data?.tally_company_name?.trim() || null;
    if (!selectedCompany) throw new Error("Select a TallyPrime company before creating a master.");
    if (!isCurrentTallyMasterSnapshot(selectedCompany, snapshotResult.data?.source_company ?? null)) {
      throw new Error("Synchronize Tally masters for the selected company before creating a master.");
    }
    const masterKey = normalizeTallyMasterKey(data.action.master_name);
    if (!masterKey) throw new Error("Enter a valid Tally master name.");

    const { data: activeRequest, error: activeError } = await sb.from("tally_master_action_queue")
      .select("id, status").eq("company_id", companyId).eq("master_type", data.action.master_type)
      .eq("source_company", selectedCompany).eq("master_key", masterKey)
      .in("status", ["QUEUED", "PROCESSING", "CREATED"]).limit(1).maybeSingle();
    if (activeError) throw new Error("Could not check for an existing Tally creation request.");
    if (activeRequest) return { actionId: activeRequest.id, status: activeRequest.status };

    const { data: created, error: createError } = await sb.from("tally_master_action_queue").insert({
      company_id: companyId,
      purchase_id: data.purchaseId,
      master_type: data.action.master_type,
      master_name: data.action.master_name,
      master_key: masterKey,
      source_company: selectedCompany,
      action: data.action as never,
      requested_by: context.userId,
      status: "QUEUED",
    }).select("id, status").single();
    if (createError?.code === "23505") {
      const { data: raced } = await sb.from("tally_master_action_queue").select("id, status")
        .eq("company_id", companyId).eq("source_company", selectedCompany).eq("master_type", data.action.master_type).eq("master_key", masterKey)
        .in("status", ["QUEUED", "PROCESSING", "CREATED"]).limit(1).maybeSingle();
      if (raced) return { actionId: raced.id, status: raced.status };
    }
    if (createError || !created) {
      throw new Error("Could not queue the approved Tally creation. Check your company access and try again.");
    }
    return { actionId: created.id, status: created.status };
  });

/** Builds the Tally voucher for a purchase (no sending). */
export const previewTallyVoucher = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const companyId = await companyOf(sb, context.userId);
    const [{ data: settings }, { data: ledgerRows }] = await Promise.all([
      sb.from("tally_settings").select("connection_mode, tally_company_name").maybeSingle(),
      sb.from("tally_default_ledger_mappings").select("default_ledger_name, tally_ledger_name").eq("company_id", companyId).limit(10),
    ]);
    const mode = (settings?.connection_mode ?? "JSON") as TallyMode;
    const ledgerMappings = Object.fromEntries((ledgerRows ?? []).map((row) => [row.default_ledger_name, row.tally_ledger_name]));
    const res = preparePurchasePayload(await loadPurchaseInput(sb, companyId, data.purchaseId), mode, settings?.tally_company_name ?? null, ledgerMappings);
    return { mode, idempotencyKey: idempotencyKey(companyId, data.purchaseId), ...(res.ok ? { ok: true as const, payload: res.payload } : { ok: false as const, errors: res.errors }) };
  });
