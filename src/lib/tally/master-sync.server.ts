import { z } from "zod";
import type { Json } from "@/integrations/supabase/types";
import { authenticateBridge } from "./bridge.server";

const MASTER_TYPES = ["STOCK_ITEM", "LEDGER", "UNIT", "STOCK_GROUP", "LEDGER_GROUP", "GODOWN"] as const;
const INCREMENTAL_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FULL_RECONCILIATION_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const FAILED_RETRY_COOLDOWN_MS = 30 * 60 * 1000;
const STALE_RUN_MS = 45 * 60 * 1000;
const RUN_SELECT = "id, status, sync_mode, source_company, since_alter_id, started_at, bridge_id, created_at";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

const MasterRecordSchema = z.object({
  name: z.string().trim().min(1).max(300),
  parent_group: z.string().trim().max(250).nullable().optional(),
  base_unit: z.string().trim().max(80).nullable().optional(),
  hsn_code: z.string().trim().max(40).nullable().optional(),
  gst_rate: z.number().min(0).max(100).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  gstin: z.string().trim().max(20).nullable().optional(),
  formal_name: z.string().trim().max(120).nullable().optional(),
  decimal_places: z.number().int().min(0).max(8).nullable().optional(),
  tally_guid: z.string().trim().max(100).nullable().optional(),
  alter_id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
});

const EventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("batch"), run_id: z.string().uuid(), master_type: z.enum(MASTER_TYPES), records: z.array(MasterRecordSchema).max(200) }),
  z.object({ event: z.literal("type_complete"), run_id: z.string().uuid(), master_type: z.enum(MASTER_TYPES), count: z.number().int().min(0).max(1_000_000), max_alter_id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  z.object({ event: z.literal("complete"), run_id: z.string().uuid(), max_alter_id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  z.object({ event: z.literal("failed"), run_id: z.string().uuid(), message: z.string().trim().min(1).max(2000) }),
]);

function dateMillis(value: string | null | undefined) {
  if (!value) return 0;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

async function queueAutomaticSync(sb: Awaited<ReturnType<typeof admin>>, companyId: string, companyName: string, settings: {
  master_last_sync_at: string | null;
  master_full_sync_at: string | null;
  master_last_alter_id: number;
}) {
  const [{ data: active }, { data: latest }] = await Promise.all([
    sb.from("tally_master_sync_runs").select(RUN_SELECT).eq("company_id", companyId).in("status", ["QUEUED", "RUNNING"]).maybeSingle(),
    sb.from("tally_master_sync_runs").select("id, status, created_at").eq("company_id", companyId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (active) return active;
  if (latest?.status === "FAILED" && Date.now() - dateMillis(latest.created_at) < FAILED_RETRY_COOLDOWN_MS) return null;

  const lastSync = dateMillis(settings.master_last_sync_at);
  if (lastSync && Date.now() - lastSync < INCREMENTAL_INTERVAL_MS) return null;
  const fullAt = dateMillis(settings.master_full_sync_at);
  const syncMode = !fullAt || Date.now() - fullAt >= FULL_RECONCILIATION_INTERVAL_MS ? "FULL" : "INCREMENTAL";
  const { data: created, error } = await sb.from("tally_master_sync_runs").insert({
    company_id: companyId,
    source_company: companyName,
    sync_mode: syncMode,
    status: "QUEUED",
    since_alter_id: settings.master_last_alter_id,
  }).select(RUN_SELECT).maybeSingle();
  if (error?.code === "23505") {
    const { data: raced } = await sb.from("tally_master_sync_runs").select(RUN_SELECT).eq("company_id", companyId).in("status", ["QUEUED", "RUNNING"]).maybeSingle();
    return raced ?? null;
  }
  if (error) throw new Error("Could not schedule the next Tally master refresh.");
  return created;
}

/** Claims a manual or periodic synchronization for the bridge's own company. */
export async function handleMasterSyncClaim(request: Request) {
  const bridge = await authenticateBridge(request);
  if (bridge instanceof Response) return bridge;
  const sb = await admin();
  const { data: settings } = await sb.from("tally_settings")
    .select("port, tally_company_name, master_last_sync_at, master_full_sync_at, master_last_alter_id")
    .eq("company_id", bridge.company_id).maybeSingle();
  const companyName = settings?.tally_company_name?.trim();
  if (!settings || !companyName) return json({ job: null, reason: "TallyPrime company is not available yet." });

  const { data: active } = await sb.from("tally_master_sync_runs")
    .select(RUN_SELECT)
    .eq("company_id", bridge.company_id).in("status", ["QUEUED", "RUNNING"]).maybeSingle();
  if (active?.status === "RUNNING") {
    const age = Date.now() - dateMillis(active.started_at);
    if (active.bridge_id === bridge.id || age >= STALE_RUN_MS) {
      await sb.from("tally_master_sync_runs").update({ status: "QUEUED", bridge_id: null, started_at: null, error_message: "Restarting an interrupted Tally master refresh." })
        .eq("id", active.id).eq("company_id", bridge.company_id).eq("status", "RUNNING");
    } else {
      return json({ job: null });
    }
  }

  let queued = active?.status === "QUEUED" ? active : null;
  if (!queued) queued = await queueAutomaticSync(sb, bridge.company_id, companyName, settings);
  if (!queued || queued.status !== "QUEUED") return json({ job: null });

  if (queued.source_company && queued.source_company !== companyName) {
    await sb.from("tally_master_sync_runs").update({ status: "FAILED", completed_at: new Date().toISOString(), error_message: "The selected TallyPrime company changed. Request a new synchronization." })
      .eq("id", queued.id).eq("company_id", bridge.company_id).eq("status", "QUEUED");
    return json({ job: null, reason: "The selected TallyPrime company changed. Request a new synchronization." });
  }

  const { data: claimed, error } = await sb.from("tally_master_sync_runs").update({
    status: "RUNNING", bridge_id: bridge.id, source_company: companyName, started_at: new Date().toISOString(), error_message: null,
  }).eq("id", queued.id).eq("company_id", bridge.company_id).eq("status", "QUEUED")
    .select("id, sync_mode, since_alter_id, source_company").maybeSingle();
  if (error) return json({ error: "Could not claim the Tally master refresh." }, 500);
  if (!claimed) return json({ job: null });
  return json({ job: { id: claimed.id, sync_mode: claimed.sync_mode, since_alter_id: claimed.since_alter_id, company: claimed.source_company, port: settings.port } });
}

/** Persists bounded master batches; only a verified final event can reconcile stale rows. */
export async function handleMasterSyncEvent(request: Request) {
  const bridge = await authenticateBridge(request);
  if (bridge instanceof Response) return bridge;
  const parsed = EventSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid Tally master sync message." }, 400);
  const event = parsed.data;
  const sb = await admin();
  const { data: run } = await sb.from("tally_master_sync_runs")
    .select("id, company_id, bridge_id, status, sync_mode, counts, max_alter_id")
    .eq("id", event.run_id).eq("company_id", bridge.company_id).maybeSingle();
  if (!run) return json({ error: "Tally master sync was not found." }, 404);
  if (run.status !== "RUNNING" || run.bridge_id !== bridge.id) return json({ error: "This Tally master sync is not assigned to this Bridge." }, 409);

  if (event.event === "failed") {
    const { data: updated } = await sb.from("tally_master_sync_runs").update({
      status: "FAILED", error_message: event.message, completed_at: new Date().toISOString(),
    }).eq("id", run.id).eq("company_id", bridge.company_id).eq("bridge_id", bridge.id).eq("status", "RUNNING").select("id").maybeSingle();
    return updated ? json({ ok: true }) : json({ error: "Could not record the failed synchronization." }, 409);
  }

  if (event.event === "batch") {
    const { error } = await sb.rpc("upsert_tally_master_batch", {
      _company: bridge.company_id,
      _sync_id: run.id,
      _master_type: event.master_type,
      _rows: event.records,
    });
    if (error) return json({ error: "Could not save this Tally master batch." }, 500);
    return json({ ok: true, received: event.records.length });
  }

  if (event.event === "type_complete") {
    const currentCounts = run.counts && typeof run.counts === "object" && !Array.isArray(run.counts)
      ? run.counts as Record<string, Json | undefined> : {};
    const updatedCounts: Json = { ...currentCounts, [event.master_type]: { count: event.count, max_alter_id: event.max_alter_id } };
    const { error } = await sb.from("tally_master_sync_runs").update({
      counts: updatedCounts,
      max_alter_id: Math.max(Number(run.max_alter_id ?? 0), event.max_alter_id),
    }).eq("id", run.id).eq("company_id", bridge.company_id).eq("bridge_id", bridge.id).eq("status", "RUNNING");
    if (error) return json({ error: "Could not record the completed Tally master set." }, 500);
    return json({ ok: true });
  }

  const counts = run.counts && typeof run.counts === "object" && !Array.isArray(run.counts)
    ? run.counts as Record<string, unknown> : {};
  if (MASTER_TYPES.some((type) => !(type in counts))) return json({ error: "The Bridge did not complete every Tally master set." }, 409);
  const { error } = await sb.rpc("finalize_tally_master_sync", {
    _company: bridge.company_id,
    _sync_id: run.id,
    _max_alter_id: event.max_alter_id,
  });
  if (error) {
    const message = "Tally did not return a complete, safe master snapshot. Existing data was left active.";
    await sb.from("tally_master_sync_runs").update({ status: "FAILED", error_message: message, completed_at: new Date().toISOString() })
      .eq("id", run.id).eq("company_id", bridge.company_id).eq("bridge_id", bridge.id).eq("status", "RUNNING");
    return json({ error: message }, 409);
  }
  return json({ ok: true, status: "COMPLETED" });
}