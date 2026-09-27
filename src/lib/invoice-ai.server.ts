import { z } from "zod";

export const AI_PROVIDER = "lovable-ai-gateway";
export const AI_MODEL = "openai/gpt-6-astra";
const GATEWAY = "https://ai.gateway.lovable.dev/v1/responses";

// ---------- Schema (strict JSON on the wire + zod validation) ----------
const numField = { type: "object", additionalProperties: false, required: ["value", "confidence"], properties: { value: { type: ["number", "null"] }, confidence: { type: "integer" } } };
const strField = { type: "object", additionalProperties: false, required: ["value", "confidence"], properties: { value: { type: ["string", "null"] }, confidence: { type: "integer" } } };
const obj = (props: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });

const ITEM_NUM = ["quantity", "free_quantity", "rate", "discount_percent", "discount_amount", "gst_percent", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "taxable_amount", "total_amount"] as const;
const ITEM_STR = ["raw_product_name", "unit", "hsn"] as const;
const TOTAL_NUM = ["subtotal", "discount", "taxable_amount", "cgst", "sgst", "igst", "cess", "round_off", "grand_total"] as const;
const HEAD_STR = ["supplier_name", "supplier_gstin", "invoice_number", "invoice_date", "due_date"] as const;

export const JSON_SCHEMA = obj({
  ...Object.fromEntries(HEAD_STR.map((k) => [k, strField])),
  tax_type: { type: "string", enum: ["CGST_SGST", "IGST", "NONE", "UNKNOWN"] },
  items: { type: "array", items: obj({ ...Object.fromEntries(ITEM_STR.map((k) => [k, strField])), ...Object.fromEntries(ITEM_NUM.map((k) => [k, numField])) }) },
  totals: obj(Object.fromEntries(TOTAL_NUM.map((k) => [k, numField]))),
  notes: { type: ["string", "null"] },
});

const zNum = z.object({ value: z.number().finite().nullable(), confidence: z.number().int().min(0).max(100) });
const zStr = z.object({ value: z.string().nullable(), confidence: z.number().int().min(0).max(100) });
const shape = <K extends string, V extends z.ZodTypeAny>(keys: readonly K[], v: V) => Object.fromEntries(keys.map((k) => [k, v])) as Record<K, V>;

export const ExtractionSchema = z.object({
  ...shape(HEAD_STR, zStr),
  tax_type: z.enum(["CGST_SGST", "IGST", "NONE", "UNKNOWN"]),
  items: z.array(z.object({ ...shape(ITEM_STR, zStr), ...shape(ITEM_NUM, zNum) })),
  totals: z.object(shape(TOTAL_NUM, zNum)),
  notes: z.string().nullable(),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

const INSTRUCTIONS = `You read Indian GST purchase invoices (bills) and return strict JSON matching the schema.
Rules:
- Never invent missing information. If a value is not clearly visible, return null with low confidence.
- Preserve original product names exactly as printed (spelling, abbreviations, pack sizes).
- Do not guess invoice numbers or GSTINs; copy them character-by-character only if legible, else null.
- supplier = the seller issuing the bill, not the buyer.
- Distinguish CGST/SGST (intra-state) from IGST (inter-state). Set tax_type accordingly; do not put IGST into CGST/SGST or vice versa.
- Detect free quantities (e.g. "Free", "Sch", "10+2") separately in free_quantity; quantity is only the billed quantity.
- Dates as YYYY-MM-DD when unambiguous (Indian bills are DD/MM/YYYY), else null.
- Amounts are plain numbers in rupees without commas or symbols.
- confidence is 0-100: how sure you are the value is read correctly from the image.
- Report the invoice's printed totals exactly; do not recalculate or correct them.`;

// ---------- Gateway call (streamed, raw HTTP) ----------
export class GatewayError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function callOnce(apiKey: string, content: Record<string, unknown>[]): Promise<string> {
  const res = await fetch(GATEWAY, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Lovable-API-Key": apiKey, "X-Lovable-AIG-SDK": "fetch" },
    body: JSON.stringify({
      model: AI_MODEL,
      instructions: INSTRUCTIONS,
      input: [{ role: "user", content }],
      stream: true,
      store: false,
      reasoning: { effort: "low" },
      text: { format: { type: "json_schema", name: "purchase_invoice", strict: true, schema: JSON_SCHEMA } },
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    let msg = body;
    try { msg = JSON.parse(body)?.error?.message ?? JSON.parse(body)?.message ?? body; } catch { /* keep text */ }
    if (res.status === 402) msg = msg || "AI credits are used up. Add credits to continue.";
    if (res.status === 429) msg = "AI service is busy. Please try again in a minute.";
    throw new GatewayError(msg || `AI request failed (${res.status})`, res.status);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "", text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const ev = JSON.parse(data);
        if (ev.type === "response.output_text.delta") text += ev.delta ?? "";
        else if (ev.type === "response.refusal.delta") throw new GatewayError("The AI declined to read this bill.", 403);
        else if (ev.type === "response.failed" || ev.type === "error") throw new GatewayError(ev.response?.error?.message ?? ev.message ?? "AI processing failed", 500);
      } catch (e) { if (e instanceof GatewayError) throw e; }
    }
  }
  return text;
}

/** Calls AI, validates against schema, retries once on invalid output. */
export async function extractInvoice(apiKey: string, content: Record<string, unknown>[]) {
  let lastErr = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const text = await callOnce(apiKey, content);
    try {
      const parsed = ExtractionSchema.safeParse(JSON.parse(text));
      if (parsed.success) return { data: parsed.data, attempts: attempt };
      lastErr = "AI response did not match the invoice format: " + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ");
    } catch {
      lastErr = "AI response was not valid JSON.";
    }
  }
  return { error: lastErr, attempts: 2 };
}
