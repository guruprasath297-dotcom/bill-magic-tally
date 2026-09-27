import { optimizeImage } from "./capture";
import { supabase } from "@/integrations/supabase/client";
import { safeName, type CapturedPage } from "@/lib/capture";

const BUCKET = "purchase-invoices";

function friendly(e: unknown): string {
  const msg = (e as { message?: string })?.message ?? String(e);
  if (typeof navigator !== "undefined" && !navigator.onLine) return "You're offline. Check your internet connection and try again.";
  if (/failed to fetch|network|load failed/i.test(msg)) return "Network problem while uploading. Check your connection and try again.";
  if (/exceeded|too large|payload/i.test(msg)) return "A file is too large to upload.";
  if (/row-level security|not authorized|permission/i.test(msg)) return "Your role doesn't allow uploading bills. Ask an admin for access.";
  return `Upload failed: ${msg}`;
}

/** Creates a DRAFT purchase and uploads every page privately. Rolls back on failure. */
export async function createDraftFromPages(companyId: string, pages: CapturedPage[], onProgress?: (done: number, total: number) => void) {
  if (!navigator.onLine) throw new Error("You're offline. Check your internet connection and try again.");

  const { data: inv, error: invErr } = await supabase
    .from("purchase_invoices")
    .insert({ company_id: companyId, status: "DRAFT" })
    .select("id")
    .single();
  if (invErr || !inv) throw new Error(friendly(invErr));

  const base = `company/${companyId}/purchases/${inv.id}`;
  const uploaded: string[] = [];
  try {
    const rows = [];
    for (let i = 0; i < pages.length; i++) {
      const raw = pages[i]!;
      const p = raw.kind === "pdf" ? raw : { ...raw, blob: await optimizeImage(raw.blob) };
      const ext = p.kind === "pdf" ? "pdf" : p.blob.type === "image/png" ? "png" : p.blob.type === "image/webp" ? "webp" : "jpg";
      const stem = safeName(p.name.replace(/\.[^.]+$/, ""));
      const path = `${base}/page-${String(i + 1).padStart(2, "0")}-${stem}.${ext}`;
      const contentType = p.kind === "pdf" ? "application/pdf" : p.blob.type || "image/jpeg";
      const { error } = await supabase.storage.from(BUCKET).upload(path, p.blob, { contentType, upsert: false });
      if (error) throw error;
      uploaded.push(path);
      rows.push({
        company_id: companyId, purchase_id: inv.id, page_number: i + 1, storage_path: path,
        file_name: p.name, mime_type: contentType, size_bytes: p.blob.size, page_count: p.pageCount ?? null,
      });
      onProgress?.(i + 1, pages.length);
    }
    const { error: filesErr } = await supabase.from("purchase_invoice_files").insert(rows);
    if (filesErr) throw filesErr;

    // Store private storage paths (never public URLs); signed URLs are generated when viewing.
    const firstImage = rows.find((r) => r.mime_type.startsWith("image/"))?.storage_path ?? null;
    const firstPdf = rows.find((r) => r.mime_type === "application/pdf")?.storage_path ?? null;
    const { error: updErr } = await supabase
      .from("purchase_invoices")
      .update({ source_image_url: firstImage, source_pdf_url: firstPdf })
      .eq("id", inv.id);
    if (updErr) throw updErr;
    await supabase.from("audit_logs").insert({ company_id: companyId, action: "BILL_UPLOADED", entity_type: "purchase", entity_id: inv.id, metadata: { pages: rows.length } });
    return inv.id;
  } catch (e) {
    if (uploaded.length) await supabase.storage.from(BUCKET).remove(uploaded).catch(() => {});
    await supabase.from("purchase_invoices").delete().eq("id", inv.id);
    throw new Error(friendly(e));
  }
}
