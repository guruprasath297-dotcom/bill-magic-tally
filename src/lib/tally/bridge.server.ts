import { createHash, randomBytes } from "crypto";
import { z } from "zod";
import { preparePurchasePayload } from "./index";
import { loadPurchaseInput } from "./load";
import { verifyBridgeReportedResult } from "./responseParser";
import type { TallyMode } from "./types";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newBridgeToken = () => `tb_${randomBytes(32).toString("hex")}`;

const STALE_LOCK_MS = 10 * 60 * 1000;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

export type Bridge = { id: string; company_id: string; name: string };

/** Validates the bearer token: must match an un-revoked bridge. */
export async function authenticateBridge(request: Request): Promise<Bridge | Response> {
  const h = request.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!/^tb_[a-f0-9]{64}$/.test(token)) return json({ error: "Invalid bridge token." }, 401);
  const sb = await admin();
  const { data } = await sb.from("tally_bridges").select("id, company_id, name, revoked_at").eq("token_hash", hashToken(token)).maybeSingle();
  if (!data || data.revoked_at) return json({ error: "Invalid or revoked bridge token." }, 401);
  return { id: data.id, company_id: data.company_id, name: data.name };
}

const HeartbeatSchema = z.object({
  computer_name: z.string().max(120).optional(),
  bridge_version: z.string().max(40).optional(),
  tally_running: z.boolean(),
  tally_company: z.string().max(200).nullable().optional(),
  tally_version: z.string().max(80).nullable().optional(),
  error: z.string().max(1000).nullable().optional(),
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
  await sb.from("tally_settings").upsert({
    company_id: b.company_id, bridge_last_seen_at: now,
    ...(d.tally_version ? { tally_version: d.tally_version } : {}), ...(d.tally_company ? { tally_company_name: d.tally_company } : {}),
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
  const { data: settings } = await sb.from("tally_settings").select("connection_mode, port, tally_company_name").eq("company_id", b.company_id).maybeSingle();
  const mode = (settings?.connection_mode ?? "JSON") as TallyMode;
  const stale = new Date(Date.now() - STALE_LOCK_MS).toISOString();
  const { data: rows } = await sb.from("tally_sync_queue").select("id, purchase_id, idempotency_key, attempts, status, bridge_id, locked_at")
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
      const input = await loadPurchaseInput(sb, b.company_id, r.purchase_id);
      const prep = preparePurchasePayload(input, mode, settings?.tally_company_name ?? null);
      if (!prep.ok) {
        await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: prep.errors.join(" "), locked_at: null }).eq("id", r.id);
        continue;
      }
      await sb.from("audit_logs").insert({ company_id: b.company_id, action: "TALLY_SYNC_STARTED", entity_type: "purchase", entity_id: r.purchase_id, metadata: { bridge: b.name, attempt: r.attempts + 1 } });
      jobs.push({
        job_id: r.id, purchase_id: r.purchase_id, idempotency_key: r.idempotency_key, mode,
        port: settings?.port ?? 9000, payload: prep.payload, tally_company: settings?.tally_company_name ?? null,
        stock_items: input.items.map((item) => ({ stock_item_name: item.stockItemName || item.name, unit: item.unit })),
      });
    } catch (e) {
      await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: e instanceof Error ? e.message : "Could not prepare voucher.", locked_at: null }).eq("id", r.id);
    }
  }
  return json({ jobs });
}

const ResultSchema = z.object({
  purchase_id: z.string().uuid(),
  idempotency_key: z.string().min(1).max(200),
  result: z.enum(["SUCCESS", "FAILED"]),
  tally_voucher_number: z.string().max(100).nullable().optional(),
  tally_response: z.unknown().optional(),
  error_message: z.string().max(2000).nullable().optional(),
  timestamp: z.string().datetime({ offset: true }),
});

export async function handleJobResult(request: Request) {
  const b = await authenticateBridge(request);
  if (b instanceof Response) return b;
  const parsed = ResultSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid result body.", issues: parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message) }, 400);
  const d = parsed.data;
  const sb = await admin();
  const { data: q } = await sb.from("tally_sync_queue").select("id, company_id, status, bridge_id, idempotency_key")
    .eq("purchase_id", d.purchase_id).eq("company_id", b.company_id).maybeSingle();
  // Same 404 for "other company" and "missing" so nothing leaks across companies.
  if (!q) return json({ error: "Job not found." }, 404);
  if (q.idempotency_key !== d.idempotency_key) return json({ error: "Idempotency key does not match." }, 409);
  if (q.status === "SYNCED") return json({ ok: true, already_synced: true });
  if (q.status !== "SYNCING" || q.bridge_id !== b.id) return json({ error: "This job is not assigned to this bridge." }, 409);

  const verified = verifyBridgeReportedResult(d.result, d.tally_response);
  const parsedTallyResponse = verified.parsed;
  const finalResult = verified.finalResult;
  const failureMessage = verified.errorMessage ?? d.error_message ?? "Tally rejected the voucher.";
  const response = (d.tally_response ?? null) as never;
  if (finalResult === "SUCCESS") {
    await sb.from("tally_sync_queue").update({ status: "SYNCED", last_error: null, tally_response: response, synced_at: d.timestamp, locked_at: null }).eq("id", q.id);
    await sb.from("purchase_invoices").update({ tally_voucher_number: parsedTallyResponse?.voucherNumber ?? d.tally_voucher_number ?? null, tally_response: response, synced_at: d.timestamp })
      .eq("id", d.purchase_id).eq("company_id", b.company_id);
    await sb.from("tally_settings").upsert({ company_id: b.company_id, last_sync_at: d.timestamp });
  } else {
    await sb.from("tally_sync_queue").update({ status: "FAILED", last_error: failureMessage, tally_response: response, locked_at: null }).eq("id", q.id);
  }
  await sb.from("audit_logs").insert({
    company_id: b.company_id, action: finalResult === "SUCCESS" ? "TALLY_SYNCED" : "TALLY_SYNC_FAILED", entity_type: "purchase", entity_id: d.purchase_id,
    metadata: { bridge: b.name, voucher_number: d.tally_voucher_number ?? null, error: finalResult === "FAILED" ? failureMessage : null },
  });
  return json({ ok: true, result: finalResult, ...(finalResult === "FAILED" ? { error_message: failureMessage } : {}) });
}
