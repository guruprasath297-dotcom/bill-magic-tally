import { useEffect, useRef, useState } from "react";
import { Camera, CameraOff } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";

type Props = {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCapture: (blob: Blob) => void;
  onFallback: () => void; // open the phone's own camera via file input
};

export function CameraDialog({ open, onOpenChange, onCapture, onFallback }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setReady(false);
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("This browser can't open the camera here. Use your phone's camera app instead.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1920 } },
          audio: false,
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
          setReady(true);
        }
      } catch (e) {
        const name = (e as DOMException).name;
        setError(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Camera permission was denied. Allow camera access in your browser settings, or use your phone's camera app instead."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "No camera was found on this device."
              : name === "NotReadableError"
                ? "The camera is being used by another app. Close it and try again."
                : "Couldn't start the camera.",
        );
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open]);

  function capture() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => { if (b) { onCapture(b); onOpenChange(false); } }, "image/jpeg", 0.92);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Take photo</DialogTitle>
          <DialogDescription>Fit the whole bill in the frame, flat and in good light.</DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive"><CameraOff className="h-4 w-4" /><AlertDescription>{error}</AlertDescription></Alert>
        ) : (
          <div className="relative overflow-hidden rounded-md bg-foreground/90">
            <video ref={videoRef} playsInline muted className="max-h-[60vh] w-full object-contain" />
            {!ready && <div className="absolute inset-0 flex items-center justify-center text-sm text-background">Starting camera…</div>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => { onOpenChange(false); onFallback(); }}>Use phone camera app</Button>
          {!error && <Button onClick={capture} disabled={!ready}><Camera className="h-4 w-4" /> Capture</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
