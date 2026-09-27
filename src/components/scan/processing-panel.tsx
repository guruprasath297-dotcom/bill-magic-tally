import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Circle } from "lucide-react";

export const STAGES = ["Uploading", "Reading invoice", "Extracting supplier", "Extracting products", "Calculating taxes", "Matching products", "Preparing verification"] as const;

/** Visual step list. `stage` is the real stage index; while AI runs we advance gently through the middle steps. */
export function ProcessingPanel({ stage, aiRunning }: { stage: number; aiRunning: boolean }) {
  const [soft, setSoft] = useState(stage);
  useEffect(() => { setSoft(stage); }, [stage]);
  useEffect(() => {
    if (!aiRunning) return;
    const t = setInterval(() => setSoft((s) => Math.min(s + 1, STAGES.length - 2)), 6000);
    return () => clearInterval(t);
  }, [aiRunning]);
  const current = Math.max(stage, soft);
  return (
    <ol className="space-y-2 rounded-lg border bg-card p-4" aria-live="polite">
      {STAGES.map((label, i) => (
        <li key={label} className="flex items-center gap-3 text-sm">
          {i < current ? <CheckCircle2 className="h-4 w-4 text-primary" /> : i === current ? <Loader2 className="h-4 w-4 animate-spin text-accent-foreground" /> : <Circle className="h-4 w-4 text-muted-foreground/50" />}
          <span className={i === current ? "font-medium" : i < current ? "text-muted-foreground" : "text-muted-foreground/70"}>{label}</span>
        </li>
      ))}
    </ol>
  );
}
