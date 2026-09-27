import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { TallyBridgeUnavailable, TallyClient, idempotencyKey, preparePurchasePayload, type TallyMode } from "./tally";

type Sb = Parameters<Parameters<ReturnType<typeof createServerFn>["handler"]>[0]>[0] extends never ? never : any; // eslint-disable-line @typescript-eslint/no-explicit-any

async function loadSettings(sb: Sb) {
  const { data } = await sb.from("tally_settings").select("connection_mode, port, tally_version, tally_company_name, bridge_last_seen_at").maybeSingle();
  return data ?? null;
}

export const testTallyConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const client = new TallyClient(await loadSettings(context.supabase));
    try {
      const r = await client.testConnection();
      return { ok: true as const, message: `Connected to Tally${r.version ? ` ${r.version}` : ""}.` };
    } catch (e) {
      return { ok: false as const, message: e instanceof TallyBridgeUnavailable ? e.message : "Could not reach Tally." };
    }
  });

/** Builds the Tally voucher for a purchase (no sending). */
export const previewTallyVoucher = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const settings = await loadSettings(sb);
    const { data: inv, error } = await sb.from("purchase_invoices")
      .select("id, company_id, invoice_number, invoice_date, taxable_amount, cgst, sgst, igst, cess, round_off, grand_total, suppliers(name, gstin, tally_ledger_name), purchase_items(raw_product_name, quantity, free_quantity, rate, taxable_amount, products(name, unit, tally_stock_item_name))")
      .eq("id", data.purchaseId).single();
    if (error || !inv) throw new Error("Purchase not found.");
    const s = inv.suppliers as { name: string; gstin: string | null; tally_ledger_name: string | null } | null;
    const mode = (settings?.connection_mode ?? "JSON") as TallyMode;
    const res = preparePurchasePayload({
      companyId: inv.company_id, purchaseId: inv.id,
      invoiceNumber: inv.invoice_number ?? "", invoiceDate: inv.invoice_date ?? "",
      supplier: { name: s?.name ?? "", gstin: s?.gstin ?? null, ledgerName: s?.tally_ledger_name ?? null },
      items: (inv.purchase_items ?? []).map((it) => {
        const p = it.products as { name: string; unit: string | null; tally_stock_item_name: string | null } | null;
        return { name: p?.name ?? it.raw_product_name ?? "", stockItemName: p?.tally_stock_item_name ?? null, unit: p?.unit ?? null,
          quantity: Number(it.quantity), freeQuantity: Number(it.free_quantity), rate: Number(it.rate), taxableAmount: Number(it.taxable_amount) };
      }),
      totals: { taxable: Number(inv.taxable_amount), cgst: Number(inv.cgst), sgst: Number(inv.sgst), igst: Number(inv.igst), cess: Number(inv.cess), roundOff: Number(inv.round_off), grandTotal: Number(inv.grand_total) },
    }, mode, settings?.tally_company_name ?? null);
    return { mode, idempotencyKey: idempotencyKey(inv.company_id, inv.id), ...(res.ok ? { ok: true as const, payload: res.payload } : { ok: false as const, errors: res.errors }) };
  });

/** Sends a queued purchase. Refuses if already synced (idempotency) or no bridge. */
export const syncPurchaseToTally = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const { data: q } = await sb.from("tally_sync_queue").select("id, status, idempotency_key").eq("purchase_id", data.purchaseId).maybeSingle();
    if (!q) return { ok: false as const, message: "This purchase is not in the Tally queue. Confirm it first." };
    if (q.status === "SYNCED") return { ok: false as const, message: "Already in Tally — it will not be sent twice." };
    if (q.status === "SYNCING") return { ok: false as const, message: "This purchase is already being sent." };
    const client = new TallyClient(await loadSettings(sb));
    try {
      await client.testConnection();
      return { ok: false as const, message: "Sending is not available yet." };
    } catch (e) {
      // Queue stays READY/FAILED; nothing is marked synced.
      return { ok: false as const, message: e instanceof Error ? e.message : "Could not reach Tally." };
    }
  });
