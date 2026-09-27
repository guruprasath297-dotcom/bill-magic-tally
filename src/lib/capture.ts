export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_PAGES = 10;

export type CapturedPage = {
  id: string;
  kind: "image" | "pdf";
  blob: Blob;
  name: string;
  size: number;
  url: string; // local object URL for preview only
  pageCount?: number | null;
  fromCamera?: boolean;
};

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export function validateImage(file: File): string | null {
  const okType = (IMAGE_TYPES as readonly string[]).includes(file.type) || (!file.type && IMAGE_EXT.test(file.name));
  if (/\.(heic|heif)$/i.test(file.name) || /heic|heif/i.test(file.type))
    return `"${file.name}" is a HEIC photo, which isn't supported. Please use JPG, PNG or WEBP (set your camera to "Most Compatible").`;
  if (!okType) return `"${file.name}" isn't a supported image. Use JPG, JPEG, PNG or WEBP.`;
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > MAX_IMAGE_BYTES) return `"${file.name}" is ${formatBytes(file.size)}. Images must be under ${formatBytes(MAX_IMAGE_BYTES)}.`;
  return null;
}

export async function validatePdf(file: File): Promise<string | null> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) return `"${file.name}" isn't a PDF.`;
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > MAX_PDF_BYTES) return `"${file.name}" is ${formatBytes(file.size)}. PDFs must be under ${formatBytes(MAX_PDF_BYTES)}.`;
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) !== "%PDF-") return `"${file.name}" doesn't look like a valid PDF file.`;
  return null;
}

/** Best-effort page count by scanning the PDF structure; returns null when unknown. */
export async function countPdfPages(file: Blob): Promise<number | null> {
  try {
    const text = new TextDecoder("latin1").decode(await file.arrayBuffer());
    const matches = text.match(/\/Type\s*\/Page(?![s\w])/g);
    return matches && matches.length > 0 ? matches.length : null;
  } catch {
    return null;
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't read this image."));
    img.src = url;
  });
}

const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't process image."))), "image/jpeg", 0.92),
  );

/** Rotate by `deg` (multiple of 90) then optionally crop a rect given in rotated-image pixels. */
export async function transformImage(
  url: string,
  deg: number,
  crop?: { x: number; y: number; width: number; height: number } | null,
): Promise<Blob> {
  const img = await loadImage(url);
  const r = ((deg % 360) + 360) % 360;
  const swap = r === 90 || r === 270;
  const rot = document.createElement("canvas");
  rot.width = swap ? img.naturalHeight : img.naturalWidth;
  rot.height = swap ? img.naturalWidth : img.naturalHeight;
  const ctx = rot.getContext("2d")!;
  ctx.translate(rot.width / 2, rot.height / 2);
  ctx.rotate((r * Math.PI) / 180);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  if (!crop) return toBlob(rot);
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(crop.width));
  out.height = Math.max(1, Math.round(crop.height));
  out.getContext("2d")!.drawImage(rot, crop.x, crop.y, crop.width, crop.height, 0, 0, out.width, out.height);
  return toBlob(out);
}

/** Shrinks very large photos (long edge > 2400px or > 1.5 MB) so uploads and AI reading stay fast. Text stays readable. */
export async function optimizeImage(blob: Blob): Promise<Blob> {
  if (!blob.type.startsWith("image/")) return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const long = Math.max(img.naturalWidth, img.naturalHeight);
    if (long <= 2400 && blob.size <= 1.5 * 1024 * 1024) return blob;
    const scale = Math.min(1, 2400 / long);
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.85));
    return out && out.size < blob.size ? out : blob;
  } catch {
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const newId = () => crypto.randomUUID();
export const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-80) || "file";
