import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { idempotencyKey, isBridgeOnline, preparePurchasePayload, type TallyMode } from "./tally";
import { loadPurchaseInput } from "./tally/load";

type Sb = SupabaseClient<Database>;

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
    const { data: bridges } = await context.supabase.from("tally_bridges")
      .select("name, status, last_heartbeat_at, tally_company, tally_version, last_error").is("revoked_at", null)
      .order("last_heartbeat_at", { ascending: false, nullsFirst: false });
    const b = bridges?.[0];
    if (!b || !isBridgeOnline({ bridge_last_seen_at: b.last_heartbeat_at })) return { ok: false as const, message: "Windows Tally Bridge is not connected." };
    if (b.status === "ERROR") return { ok: false as const, message: `Bridge "${b.name}" reported an error: ${b.last_error ?? "unknown"}` };
    if (b.status === "TALLY_NOT_RUNNING") return { ok: false as const, message: `Bridge "${b.name}" is online, but TallyPrime is not running.` };
    return { ok: true as const, message: `Bridge "${b.name}" is online and TallyPrime${b.tally_version ? ` ${b.tally_version}` : ""} is running${b.tally_company ? ` with company "${b.tally_company}"` : ""}.` };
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
    await supabaseAdmin.from("audit_logs").insert({ company_id: companyId, user_id: context.userId, action: "TALLY_BRIDGE_REVOKED", entity_type: "tally_bridge", entity_id: data.bridgeId, metadata: {} });
    return { ok: true };
  });

/** Puts a FAILED job back to READY so the bridge picks it up again. */
export const retryTallySync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase.from("tally_sync_queue").update({ status: "READY", last_error: null, bridge_id: null, locked_at: null })
      .eq("purchase_id", data.purchaseId).eq("status", "FAILED").select("id").maybeSingle();
    if (error || !row) throw new Error("Only failed purchases can be retried.");
    return { ok: true };
  });

/** Builds the Tally voucher for a purchase (no sending). */
export const previewTallyVoucher = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const companyId = await companyOf(sb, context.userId);
    const { data: settings } = await sb.from("tally_settings").select("connection_mode, tally_company_name").maybeSingle();
    const mode = (settings?.connection_mode ?? "JSON") as TallyMode;
    const res = preparePurchasePayload(await loadPurchaseInput(sb, companyId, data.purchaseId), mode, settings?.tally_company_name ?? null);
    return { mode, idempotencyKey: idempotencyKey(companyId, data.purchaseId), ...(res.ok ? { ok: true as const, payload: res.payload } : { ok: false as const, errors: res.errors }) };
  });
