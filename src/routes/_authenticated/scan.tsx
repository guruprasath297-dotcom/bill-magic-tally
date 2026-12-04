import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowDown, ArrowUp, Camera, CheckCircle2, Crop, FileText, ImagePlus, Plus, RefreshCw, RotateCw, Trash2, Upload, AlertTriangle,
} from "lucide-react";
import { PageHeader } from "@/components/empty-state";
import { CameraDialog } from "@/components/scan/camera-dialog";
import { ImageEditor } from "@/components/scan/image-editor";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Progress } from "@/components/ui/progress";
import { useMembership } from "@/lib/company";
import {
  MAX_IMAGE_BYTES, MAX_PAGES, MAX_PDF_BYTES, countPdfPages, formatBytes, newId, transformImage, validateImage, validatePdf,
  type CapturedPage,
} from "@/lib/capture";
import { createDraftFromPages } from "@/lib/purchase-upload";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { processPurchaseInvoice } from "@/lib/invoice-processing.functions";
import { ProcessingPanel } from "@/components/scan/processing-panel";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/scan")({
  head: () => ({
    meta: [
      { title: `Scan Purchase — ${APP_NAME}` },
      { name: "description", content: "Photograph or upload a purchase bill to save it as a draft." },
      { property: "og:title", content: `Scan Purchase — ${APP_NAME}` },
      { property: "og:description", content: "Photograph or upload a purchase bill to save it as a draft." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ScanPage,
});

function ScanPage() {
  const { data: m } = useMembership();
  const qc = useQueryClient();
  const processAI = useServerFn(processPurchaseInvoice);
  const navigate = useNavigate();
  const [aiStage, setAiStage] = useState<number | null>(null);
  const canWrite = !!m?.roles.some((r) => r !== "VIEWER");
  const [pages, setPages] = useState<CapturedPage[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [retakeId, setRetakeId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);

  const imageInput = useRef<HTMLInputElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => () => pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const current = pages.find((p) => p.id === selected) ?? pages[0] ?? null;
  const editing = pages.find((p) => p.id === editId) ?? null;

  function addPages(newPages: CapturedPage[]) {
    setDoneId(null);
    setPages((prev) => {
      const room = MAX_PAGES - prev.length;
      if (newPages.length > room) {
        setErrors((e) => [...e, `A bill can have at most ${MAX_PAGES} pages.`]);
        newPages.slice(room).forEach((p) => URL.revokeObjectURL(p.url));
      }
      return [...prev, ...newPages.slice(0, Math.max(0, room))];
    });
    if (newPages[0]) setSelected(newPages[0].id);
  }

  function replacePage(id: string, blob: Blob, extra?: Partial<CapturedPage>) {
    setPages((prev) => prev.map((p) => {
      if (p.id !== id) return p;
      URL.revokeObjectURL(p.url);
      return { ...p, ...extra, blob, size: blob.size, url: URL.createObjectURL(blob) };
    }));
  }

  function onImages(files: FileList | null) {
    if (!files?.length) return;
    const errs: string[] = [];
    const ok: CapturedPage[] = [];
    for (const f of Array.from(files)) {
      const err = validateImage(f);
      if (err) errs.push(err);
      else ok.push({ id: newId(), kind: "image", blob: f, name: f.name, size: f.size, url: URL.createObjectURL(f) });
    }
    setErrors(errs);
    addPages(ok);
  }

  async function onPdfs(files: FileList | null) {
    if (!files?.length) return;
    const errs: string[] = [];
    const ok: CapturedPage[] = [];
    for (const f of Array.from(files)) {
      const err = await validatePdf(f);
      if (err) { errs.push(err); continue; }
      ok.push({ id: newId(), kind: "pdf", blob: f, name: f.name, size: f.size, url: URL.createObjectURL(f), pageCount: await countPdfPages(f) });
    }
    setErrors(errs);
    addPages(ok);
  }

  function onCameraBlob(blob: Blob) {
    setErrors([]);
    if (retakeId) {
      replacePage(retakeId, blob, { name: `photo-${Date.now()}.jpg` });
      setSelected(retakeId);
      setRetakeId(null);
      return;
    }
    addPages([{ id: newId(), kind: "image", blob, name: `photo-${Date.now()}.jpg`, size: blob.size, url: URL.createObjectURL(blob), fromCamera: true }]);
  }

  function onNativeCapture(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    const err = validateImage(f);
    if (err) { setErrors([err]); return; }
    onCameraBlob(f);
  }

  async function rotate(p: CapturedPage) {
    try { replacePage(p.id, await transformImage(p.url, 90)); }
    catch (e) { toast.error((e as Error).message); }
  }

  function remove(id: string) {
    setPages((prev) => {
      const p = prev.find((x) => x.id === id);
      if (p) URL.revokeObjectURL(p.url);
      return prev.filter((x) => x.id !== id);
    });
    if (selected === id) setSelected(null);
  }

  function move(i: number, dir: -1 | 1) {
    setPages((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  }

  function openCamera(replaceId: string | null = null) {
    setRetakeId(replaceId);
    setCameraOpen(true);
  }

  async function processBill() {
    if (!m?.company || !pages.length) return;
    const tooBig = pages.find((p) => p.size > (p.kind === "pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES));
    if (tooBig) { setErrors([`"${tooBig.name}" is too large (${formatBytes(tooBig.size)}).`]); return; }
    setErrors([]);
    setUploading({ done: 0, total: pages.length });
    try {
      const id = await createDraftFromPages(m.company.id, pages, (done, total) => setUploading({ done, total }));
      pages.forEach((p) => URL.revokeObjectURL(p.url));
      setPages([]);
      setSelected(null);
      setDoneId(id);
      qc.invalidateQueries({ queryKey: ["purchases"] });
      qc.invalidateQueries({ queryKey: ["dashboard-stats"] });
      toast.success("Bill uploaded successfully.");
      setUploading(null);
      setAiStage(1);
      try {
        const r = await processAI({ data: { purchaseId: id } });
        if (r.ok) toast.success("Bill details read. Please verify.");
        else toast.error(r.error);
      } catch (err) { toast.error((err as Error).message); }
      setAiStage(null);
      qc.invalidateQueries({ queryKey: ["purchases"] });
      navigate({ to: "/purchases/$purchaseId", params: { purchaseId: id } });
    } catch (e) {
      setErrors([(e as Error).message]);
      toast.error((e as Error).message);
    } finally {
      setUploading(null);
    }
  }

  const hiddenInputs = (
    <>
      <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" multiple hidden onChange={(e) => { onImages(e.target.files); e.target.value = ""; }} />
      <input ref={pdfInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { onPdfs(e.target.files); e.target.value = ""; }} />
      <input ref={captureInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { onNativeCapture(e.target.files); e.target.value = ""; }} />
    </>
  );

  if (!canWrite) {
    return (
      <div>
        <PageHeader title="Scan Purchase" />
        <Alert><AlertTitle>View-only access</AlertTitle><AlertDescription>Your role can't upload bills. Ask an admin to change your role.</AlertDescription></Alert>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {hiddenInputs}
      <PageHeader title="Scan Purchase" description="Photograph or upload the bill. Add every page before processing." />

      {doneId && (
        <Alert className="border-primary/40 bg-primary/5">
          <CheckCircle2 className="h-4 w-4 text-primary" />
          <AlertTitle>Bill uploaded successfully.</AlertTitle>
          <AlertDescription>
            Opening it for verification… You can also find it in{" "}
            <Link to="/purchases/$purchaseId" params={{ purchaseId: doneId }} className="font-medium text-primary underline-offset-4 hover:underline">Purchases</Link>.
          </AlertDescription>
        </Alert>
      )}

      {(uploading || aiStage !== null) && <ProcessingPanel stage={uploading ? 0 : aiStage ?? 1} aiRunning={aiStage !== null} />}

      {errors.length > 0 && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{errors.length === 1 ? "There's a problem" : "Some files couldn't be added"}</AlertTitle>
          <AlertDescription><ul className="list-disc pl-4">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul></AlertDescription>
        </Alert>
      )}

      {!pages.length ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <BigAction icon={Camera} title="Take photo" hint="Use your camera" onClick={() => openCamera()} primary />
          <BigAction icon={ImagePlus} title="Upload image" hint={`JPG, PNG, WEBP · up to ${formatBytes(MAX_IMAGE_BYTES)}`} onClick={() => imageInput.current?.click()} />
          <BigAction icon={FileText} title="Upload PDF" hint={`PDF · up to ${formatBytes(MAX_PDF_BYTES)}`} onClick={() => pdfInput.current?.click()} />
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <div className="space-y-3">
            <div className="flex min-h-[320px] items-center justify-center overflow-hidden rounded-lg border bg-muted/50 p-3">
              {current?.kind === "image" ? (
                <img src={current.url} alt={`Preview of ${current.name}`} className="max-h-[65vh] w-auto rounded object-contain" />
              ) : current ? (
                <div className="text-center">
                  <FileText className="mx-auto h-16 w-16 text-primary" />
                  <div className="mt-3 font-medium">{current.name}</div>
                  <div className="text-sm text-muted-foreground">
                    {formatBytes(current.size)}{current.pageCount ? ` · ${current.pageCount} page${current.pageCount > 1 ? "s" : ""}` : " · page count unavailable"}
                  </div>
                  <a href={current.url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-primary hover:underline">Open preview</a>
                </div>
              ) : null}
            </div>
            {current?.kind === "image" && (
              <div className="flex flex-wrap gap-2">
                {current.fromCamera && <Button variant="outline" onClick={() => openCamera(current.id)}><RefreshCw className="h-4 w-4" /> Retake</Button>}
                <Button variant="outline" onClick={() => rotate(current)}><RotateCw className="h-4 w-4" /> Rotate</Button>
                <Button variant="outline" onClick={() => setEditId(current.id)}><Crop className="h-4 w-4" /> Crop</Button>
              </div>
            )}
          </div>

          <aside className="space-y-4">
            <div className="rounded-lg border bg-card">
              <div className="border-b px-4 py-3 text-sm font-medium">Pages ({pages.length}/{MAX_PAGES})</div>
              <ol className="divide-y">
                {pages.map((p, i) => (
                  <li key={p.id} className={`flex items-center gap-3 px-3 py-2 ${current?.id === p.id ? "bg-secondary" : ""}`}>
                    <button type="button" onClick={() => setSelected(p.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                      {p.kind === "image"
                        ? <img src={p.url} alt="" loading="lazy" decoding="async" className="h-12 w-10 shrink-0 rounded border object-cover" />
                        : <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded border bg-muted"><FileText className="h-5 w-5 text-primary" /></div>}
                      <div className="min-w-0">
                        <div className="text-sm font-medium">Page {i + 1}</div>
                        <div className="truncate text-xs text-muted-foreground">{p.kind === "pdf" ? "PDF" : "Image"} · {formatBytes(p.size)}</div>
                      </div>
                    </button>
                    <div className="flex shrink-0">
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Move down" disabled={i === pages.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove page" onClick={() => remove(p.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                    </div>
                  </li>
                ))}
              </ol>
              <div className="grid grid-cols-3 gap-1 border-t p-2">
                <Button variant="ghost" size="sm" onClick={() => openCamera()} disabled={pages.length >= MAX_PAGES}><Plus className="h-3 w-3" /> Photo</Button>
                <Button variant="ghost" size="sm" onClick={() => imageInput.current?.click()} disabled={pages.length >= MAX_PAGES}><Plus className="h-3 w-3" /> Image</Button>
                <Button variant="ghost" size="sm" onClick={() => pdfInput.current?.click()} disabled={pages.length >= MAX_PAGES}><Plus className="h-3 w-3" /> PDF</Button>
              </div>
            </div>

            {uploading ? (
              <div className="space-y-2 rounded-lg border bg-card p-4">
                <div className="text-sm">Uploading page {Math.min(uploading.done + 1, uploading.total)} of {uploading.total}…</div>
                <Progress value={(uploading.done / uploading.total) * 100} />
              </div>
            ) : (
              <div className="space-y-2">
                <Button size="lg" className="w-full" onClick={processBill}><Upload className="h-4 w-4" /> Process Bill</Button>
                <Button variant="ghost" className="w-full" onClick={() => { pages.forEach((p) => URL.revokeObjectURL(p.url)); setPages([]); setErrors([]); }}>Start over</Button>
              </div>
            )}
          </aside>
        </div>
      )}

      <CameraDialog open={cameraOpen} onOpenChange={setCameraOpen} onCapture={onCameraBlob} onFallback={() => captureInput.current?.click()} />
      <ImageEditor open={!!editing} onOpenChange={(o) => !o && setEditId(null)} url={editing?.url ?? null} onSave={(b) => editing && replacePage(editing.id, b)} />
    </div>
  );
}

function BigAction({ icon: Icon, title, hint, onClick, primary }: { icon: typeof Camera; title: string; hint: string; onClick: () => void; primary?: boolean }) {
  return (
    <button type="button" onClick={onClick}
      className={`flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${primary ? "border-primary/50 bg-primary/5 hover:bg-primary/10" : "bg-card hover:border-primary/40 hover:bg-secondary"}`}>
      <div className={`rounded-full p-4 ${primary ? "bg-primary text-primary-foreground" : "bg-secondary text-primary"}`}><Icon className="h-7 w-7" /></div>
      <div className="font-display text-lg font-semibold uppercase tracking-wide">{title}</div>
      <div className="text-xs text-muted-foreground">{hint}</div>
    </button>
  );
}
