import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AI_MODEL, AI_PROVIDER, GatewayError, extractInvoice, type Extraction } from "./invoice-ai.server";
import { calculate, normalizeName, similarity } from "./invoice-checks";

const BUCKET = "purchase-invoices";
const isoDate = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) ? d : null);

export const processPurchaseInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ purchaseId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const started = Date.now();
    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey) throw new Error("AI is not configured for this app.");

    const { data: inv, error: invErr } = await sb.from("purchase_invoices").select("id, company_id, status").eq("id", data.purchaseId).single();
    if (invErr || !inv) throw new Error("Purchase not found.");
    if (["APPROVED", "CONFIRMED", "CANCELLED"].includes(inv.status)) throw new Error("This purchase is already confirmed or cancelled.");

    const log = async (status: string, extra: { extraction_result?: unknown; error?: string; attempts?: number }) => {
      await sb.from("ai_processing_logs").insert({
        company_id: inv.company_id, purchase_id: inv.id, status, provider: AI_PROVIDER, model: AI_MODEL,
        extraction_result: (extra.extraction_result ?? null) as never, error: extra.error ?? null,
        processing_ms: Date.now() - started, attempts: extra.attempts ?? 1, created_by: context.userId,
      });
    };
    const fail = async (msg: string, attempts = 1) => {
      await sb.from("purchase_invoices").update({ status: "AI_PROCESSING_FAILED" }).eq("id", inv.id);
      await log("FAILED", { error: msg, attempts });
      await sb.from("audit_logs").insert({ company_id: inv.company_id, action: "AI_PROCESSING_FAILED", entity_type: "purchase", entity_id: inv.id, metadata: { error: msg } });
      return { ok: false as const, error: msg };
    };

    await sb.from("purchase_invoices").update({ status: "AI_PROCESSING" }).eq("id", inv.id);

    // 1. Load private files (RLS-scoped to the caller's company)
    const { data: files } = await sb.from("purchase_invoice_files").select("storage_path, mime_type, file_name, page_number").eq("purchase_id", inv.id).order("page_number");
    if (!files?.length) return fail("No bill pages were found for this purchase.");
    const content: Record<string, unknown>[] = [{ type: "input_text", text: `Extract this purchase invoice (${files.length} page file(s), in order).` }];
    for (const f of files) {
      const { data: blob, error } = await sb.storage.from(BUCKET).download(f.storage_path);
      if (error || !blob) return fail("Could not read a bill page from storage.");
      const b64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
      const url = `data:${f.mime_type};base64,${b64}`;
      content.push(f.mime_type === "application/pdf"
        ? { type: "input_file", filename: f.file_name ?? `page-${f.page_number}.pdf`, file_data: url }
        : { type: "input_image", image_url: url, detail: "high" });
    }

    // 2. AI extraction with schema validation + one retry
    let result: Awaited<ReturnType<typeof extractInvoice>>;
    try {
      result = await extractInvoice(apiKey, content);
    } catch (e) {
      const msg = e instanceof GatewayError ? e.message : `AI processing failed: ${(e as Error).message}`;
      return fail(msg);
    }
    if (!("data" in result) || !result.data) return fail(result.error ?? "AI extraction failed.", result.attempts);
    const x: Extraction = result.data;

    // 3. Supplier matching (GSTIN first, then normalized name). Never auto-create.
    const gstin = x.supplier_gstin.value?.toUpperCase().replace(/\s/g, "") ?? null;
    let supplierId: string | null = null;
    let supplierMatch: { method: string; supplier_id: string | null; name: string | null; score?: number } = { method: "NEW_SUPPLIER", supplier_id: null, name: null };
    const { data: suppliers } = await sb.from("suppliers").select("id, name, gstin").eq("active", true);
    if (gstin) {
      const s = suppliers?.find((s) => s.gstin === gstin);
      if (s) { supplierId = s.id; supplierMatch = { method: "GSTIN", supplier_id: s.id, name: s.name }; }
    }
    if (!supplierId && x.supplier_name.value) {
      const n = normalizeName(x.supplier_name.value);
      const exact = suppliers?.find((s) => normalizeName(s.name) === n);
      if (exact) supplierMatch = { method: "NAME", supplier_id: exact.id, name: exact.name };
      else {
        const best = (suppliers ?? []).map((s) => ({ s, score: similarity(s.name, x.supplier_name.value!) })).sort((a, b) => b.score - a.score)[0];
        if (best && best.score >= 0.6) supplierMatch = { method: "FUZZY_NAME", supplier_id: best.s.id, name: best.s.name, score: Math.round(best.score * 100) };
      }
      // Name matches are suggestions only; GSTIN match is linked directly.
    }

    // 4. Product matching
    const [{ data: products }, { data: aliases }] = await Promise.all([
      sb.from("products").select("id, name, sku, barcode").eq("active", true),
      sb.from("product_aliases").select("product_id, supplier_id, alias_name"),
    ]);
    const suggestedSupplier = supplierMatch.supplier_id;
    const matchProduct = (raw: string | null) => {
      if (!raw) return { product_id: null, status: "UNMATCHED", method: null as string | null };
      const n = normalizeName(raw);
      const a1 = aliases?.find((a) => !a.supplier_id && normalizeName(a.alias_name) === n);
      if (a1) return { product_id: a1.product_id, status: "MATCHED", method: "ALIAS" };
      const a2 = suggestedSupplier ? aliases?.find((a) => a.supplier_id === suggestedSupplier && normalizeName(a.alias_name) === n) : null;
      if (a2) return { product_id: a2.product_id, status: "MATCHED", method: "SUPPLIER_ALIAS" };
      const tokens = new Set(n.split(" "));
      const sku = products?.find((p) => p.sku && tokens.has(normalizeName(p.sku)));
      if (sku) return { product_id: sku.id, status: "MATCHED", method: "SKU" };
      const bc = products?.find((p) => p.barcode && raw.includes(p.barcode));
      if (bc) return { product_id: bc.id, status: "MATCHED", method: "BARCODE" };
      const ex = products?.find((p) => normalizeName(p.name) === n);
      if (ex) return { product_id: ex.id, status: "MATCHED", method: "EXACT_NAME" };
      const best = (products ?? []).map((p) => ({ p, score: similarity(p.name, raw) })).sort((a, b) => b.score - a.score)[0];
      if (best && best.score >= 0.5) return { product_id: best.p.id, status: "NEEDS_VERIFICATION", method: `FUZZY_${Math.round(best.score * 100)}` };
      return { product_id: null, status: "UNMATCHED", method: null };
    };

    // 5. Calculation validation (never silently corrected)
    const v = <T,>(f: { value: T }) => f.value;
    const itemsFlat = x.items.map((it) => ({
      quantity: v(it.quantity), rate: v(it.rate), discount_percent: v(it.discount_percent), discount_amount: v(it.discount_amount),
      gst_percent: v(it.gst_percent), cgst_amount: v(it.cgst_amount), sgst_amount: v(it.sgst_amount), igst_amount: v(it.igst_amount),
      cess_amount: v(it.cess_amount), taxable_amount: v(it.taxable_amount), total_amount: v(it.total_amount),
    }));
    const T = x.totals;
    const check = calculate(itemsFlat, { discount: v(T.discount), taxable_amount: v(T.taxable_amount), cgst: v(T.cgst), sgst: v(T.sgst), igst: v(T.igst), cess: v(T.cess), round_off: v(T.round_off), grand_total: v(T.grand_total) });

    // 6. Save
    await sb.from("purchase_items").delete().eq("purchase_id", inv.id);
    const rows = x.items.map((it, i) => {
      const m = matchProduct(it.raw_product_name.value);
      const conf = Object.fromEntries(Object.entries(it).map(([k, f]) => [k, f.confidence]));
      const f = itemsFlat[i]!;
      return {
        purchase_id: inv.id, line_number: i + 1, raw_product_name: it.raw_product_name.value, unit: it.unit.value, unit_extracted: it.unit.value, hsn: it.hsn.value,
        quantity: f.quantity ?? 0, free_quantity: v(it.free_quantity) ?? 0, rate: f.rate ?? 0,
        discount_percent: f.discount_percent ?? 0, discount_amount: f.discount_amount ?? 0, gst_percent: f.gst_percent ?? 0,
        cgst_amount: f.cgst_amount ?? 0, sgst_amount: f.sgst_amount ?? 0, igst_amount: f.igst_amount ?? 0, cess_amount: f.cess_amount ?? 0,
        taxable_amount: f.taxable_amount ?? 0, total_amount: f.total_amount ?? 0,
        ai_confidence: Math.min(...Object.values(conf)), field_confidence: conf,
        product_id: m.product_id, match_status: m.status, match_method: m.method, manually_verified: false,
      };
    });
    if (rows.length) {
      const { error } = await sb.from("purchase_items").insert(rows);
      if (error) return fail(`Could not save extracted items: ${error.message}`, result.attempts);
    }
    const extraction = { ai: x, supplier_match: supplierMatch, supplier_gstin: gstin, validation: check };
    const { error: upErr } = await sb.from("purchase_invoices").update({
      status: "PENDING_REVIEW", supplier_id: supplierId, invoice_number: x.invoice_number.value,
      invoice_date: isoDate(x.invoice_date.value), due_date: isoDate(x.due_date.value),
      subtotal: v(T.subtotal) ?? 0, discount: v(T.discount) ?? 0, taxable_amount: v(T.taxable_amount) ?? 0,
      cgst: v(T.cgst) ?? 0, sgst: v(T.sgst) ?? 0, igst: v(T.igst) ?? 0, cess: v(T.cess) ?? 0,
      round_off: v(T.round_off) ?? 0, grand_total: v(T.grand_total) ?? 0,
      extraction: extraction as never, ai_processed_at: new Date().toISOString(),
    }).eq("id", inv.id);
    if (upErr) return fail(`Could not save extracted details: ${upErr.message}`, result.attempts);
    await log("SUCCESS", { extraction_result: x, attempts: result.attempts });
    await sb.from("audit_logs").insert({ company_id: inv.company_id, action: "AI_PROCESSED", entity_type: "purchase", entity_id: inv.id, metadata: { items: rows.length, total_mismatch: check.totalMismatch } });
    return { ok: true as const };
  });
