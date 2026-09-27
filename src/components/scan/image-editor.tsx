import { useCallback, useEffect, useState } from "react";
import Cropper, { type Area } from "react-easy-crop";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { transformImage } from "@/lib/capture";

export function ImageEditor({ url, open, onOpenChange, onSave }: {
  url: string | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (blob: Blob) => void;
}) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [area, setArea] = useState<Area | null>(null);
  const [busy, setBusy] = useState(false);
  const [aspect, setAspect] = useState(3 / 4);

  useEffect(() => { if (open) { setCrop({ x: 0, y: 0 }); setZoom(1); setRotation(0); setArea(null); } }, [open, url]);
  const onComplete = useCallback((_: Area, px: Area) => setArea(px), []);

  async function save() {
    if (!url) return;
    setBusy(true);
    try {
      onSave(await transformImage(url, rotation, area));
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader><DialogTitle>Crop & rotate</DialogTitle><p className="text-sm text-muted-foreground">Zoom in and drag to trim the edges, then Apply.</p></DialogHeader>
        <div className="relative h-[55vh] overflow-hidden rounded-md bg-muted">
          {url && (
            <Cropper image={url} crop={crop} zoom={zoom} rotation={rotation} aspect={rotation % 180 === 0 ? aspect : 1 / aspect}
              onMediaLoaded={(m) => setAspect(m.naturalWidth / m.naturalHeight)}
              objectFit="contain" onCropChange={setCrop} onZoomChange={setZoom} onCropComplete={onComplete} restrictPosition={false} />
          )}
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-1 items-center gap-3"><span className="text-xs text-muted-foreground">Zoom</span><Slider min={1} max={4} step={0.05} value={[zoom]} onValueChange={(v) => setZoom(v[0] ?? 1)} /></div>
          <Button type="button" variant="outline" onClick={() => setRotation((r) => (r + 90) % 360)}><RotateCw className="h-4 w-4" /> Rotate</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy}>{busy ? "Applying…" : "Apply"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
