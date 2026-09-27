import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, RefreshCw, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/empty-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ProcessingPanel } from "@/components/scan/processing-panel";
import { processPurchaseInvoice } from "@/lib/invoice-processing.functions";
import { LOW_CONFIDENCE, type CalcIssue } from "@/lib/invoice-checks";
import { formatINR } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/purchases/$purchaseId")({
  head: () => ({
    meta: [
      { title: `Verify purchase — ${APP_NAME}` },
      { name: "description", content: "Review details read from a purchase bill." },
      { property: "og:title", content: `Verify purchase — ${APP_NAME}` },
      { property: "og:description", content: "Review details read from a purchase bill." },
    ],
  }),
  component: PurchaseDetail,
});

type TotalKey = "subtotal" | "discount" | "taxable_amount" | "cgst" | "sgst" | "igst" | "cess" | "round_off" | "grand_total";
type Field = { value: string | number | null; confidence: number };
type Extraction = {
  ai: { supplier_name: Field; supplier_gstin: Field; invoice_number: Field; invoice_date: Field; due_date: Field; tax_type: string; totals: Record<TotalKey, Field>; notes: string | null };
  supplier_match: { method: string; supplier_id: string | null; name: string | null; score?: number };
  validation: { calculated: { gross: number; discount: number; taxable: number; gst: number; cess: number; grand_total: number }; issues: CalcIssue[]; totalMismatch: boolean };
};

function Conf({ c }: { c: number | undefined }) {
  if (c == null) return null;
  return <span className={cn("ml-1 rounded px-1 text-[10px] tabular-nums", c < LOW_CONFIDENCE ? "bg-destructive/15 text-destructive" : "text-muted-foreground")}>{c}%</span>;
}
function Val({ f, money }: { f?: Field | undefined; money?: boolean }) {
  const low = f && f.confidence < LOW_CONFIDENCE;
  const v = f?.value;
  return (
    <span className={cn(low && "rounded bg-destructive/10 px-1")}>
      {v == null || v === "" ? <span className="text-muted-foreground">Not visible</span> : money && typeof v === "number" ? formatINR(v) : String(v)}
      <Conf c={f?.confidence} />
    </span>
  );
}

function PurchaseDetail() {
  const { purchaseId } = Route.useParams();
  const qc = useQueryClient();
  const process = useServerFn(processPurchaseInvoice);
  const [running, setRunning] = useState(false);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["purchase", purchaseId],
    queryFn: async () => {
      const [inv, items, logs] = await Promise.all([
        supabase.from("purchase_invoices").select("*, suppliers(name)").eq("id", purchaseId).single(),
        supabase.from("purchase_items").select("*, products(name)").eq("purchase_id", purchaseId).order("line_number"),
        supabase.from("ai_processing_logs").select("status, error, processing_ms, created_at").eq("purchase_id", purchaseId).order("created_at", { ascending: false }).limit(1),
      ]);
      if (inv.error) throw inv.error;
      return { inv: inv.data, items: items.data ?? [], lastLog: logs.data?.[0] ?? null };
    },
  });

  async function runAI() {
    setRunning(true);
    try {
      const r = await process({ data: { purchaseId } });
      if (r.ok) toast.success("Bill details read. Please verify.");
      else toast.error(r.error);
    } catch (e) { toast.error((e as Error).message); }
    finally {
      setRunning(false);
      refetch();
      qc.invalidateQueries({ queryKey: ["purchases"] });
    }
  }

  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const { inv, items, lastLog } = data;
  const ex = inv.extraction as unknown as Extraction | null;
  const T = ex?.ai.totals;
  const sm = ex?.supplier_match;

  return (
    <div className="space-y-6">
      <Link to="/purchases" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Purchases</Link>
      <PageHeader
        title={inv.invoice_number ? `Invoice ${inv.invoice_number}` : "Purchase bill"}
        description={`Status: ${inv.status.replace(/_/g, " ").toLowerCase()}`}
        action={inv.status !== "APPROVED" && (
          <Button onClick={runAI} disabled={running || inv.status === "AI_PROCESSING"} variant={ex ? "outline" : "default"}>
            {ex ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />} {ex ? "Read again" : "Read bill with AI"}
          </Button>
        )}
      />

      {running && <ProcessingPanel stage={1} aiRunning />}

      {inv.status === "AI_PROCESSING_FAILED" && !running && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>AI couldn't read this bill</AlertTitle>
          <AlertDescription>{lastLog?.error ?? "Unknown error."} You can try again, or enter the details manually (manual entry arrives with the verification step).</AlertDescription>
        </Alert>
      )}

      {ex && !running && (
        <>
          {ex.validation.totalMismatch && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Invoice total does not match calculated total.</AlertTitle>
              <AlertDescription>
                Bill shows {T?.grand_total.value != null ? formatINR(Number(T.grand_total.value)) : "no total"}; calculated {formatINR(ex.validation.calculated.grand_total ?? 0)}. Nothing was changed automatically.
              </AlertDescription>
            </Alert>
          )}
          {ex.validation.issues.length > 0 && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Calculation differences</AlertTitle>
              <AlertDescription><ul className="list-disc pl-4">{ex.validation.issues.map((i, k) => <li key={k}><b>{i.scope}:</b> {i.message}</li>)}</ul></AlertDescription>
            </Alert>
          )}

          <section className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3">
            <div><p className="text-xs text-muted-foreground">Supplier (on bill)</p><Val f={ex.ai.supplier_name} /></div>
            <div><p className="text-xs text-muted-foreground">GSTIN</p><Val f={ex.ai.supplier_gstin} /></div>
            <div>
              <p className="text-xs text-muted-foreground">Supplier match</p>
              {sm?.supplier_id ? (
                <span>
                  <Link to="/suppliers/$supplierId" params={{ supplierId: sm.supplier_id }} className="font-medium text-primary hover:underline">{sm.name}</Link>{" "}
                  <Badge variant={sm.method === "GSTIN" ? "secondary" : "outline"}>{sm.method === "GSTIN" ? "Matched by GSTIN" : "Suggested — verify"}</Badge>
                </span>
              ) : <Badge variant="outline">New Supplier</Badge>}
            </div>
            <div><p className="text-xs text-muted-foreground">Invoice number</p><Val f={ex.ai.invoice_number} /></div>
            <div><p className="text-xs text-muted-foreground">Invoice date</p><Val f={ex.ai.invoice_date} /></div>
            <div><p className="text-xs text-muted-foreground">Due date</p><Val f={ex.ai.due_date} /></div>
            <div><p className="text-xs text-muted-foreground">Tax type</p><span>{ex.ai.tax_type === "CGST_SGST" ? "CGST + SGST" : ex.ai.tax_type}</span></div>
          </section>

          <section className="overflow-x-auto rounded-lg border bg-card">
            <Table>
              <TableHeader><TableRow>
                <TableHead>#</TableHead><TableHead>Product on bill</TableHead><TableHead>Match</TableHead><TableHead>HSN</TableHead>
                <TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Free</TableHead><TableHead>Unit</TableHead>
                <TableHead className="text-right">Rate</TableHead><TableHead className="text-right">Disc</TableHead><TableHead className="text-right">GST%</TableHead>
                <TableHead className="text-right">Taxable</TableHead><TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {items.map((it) => {
                  const c = (it.field_confidence ?? {}) as Record<string, number>;
                  const cell = (k: string, v: React.ReactNode, right = true) => (
                    <TableCell className={cn(right && "text-right tabular-nums", (c[k] ?? 100) < LOW_CONFIDENCE && "bg-destructive/10")}>{v}<Conf c={c[k]} /></TableCell>
                  );
                  return (
                    <TableRow key={it.id}>
                      <TableCell>{it.line_number}</TableCell>
                      {cell("raw_product_name", it.raw_product_name ?? "—", false)}
                      <TableCell>
                        {it.match_status === "MATCHED" ? <span className="text-sm">{(it.products as { name: string } | null)?.name}</span>
                          : it.match_status === "NEEDS_VERIFICATION" ? <span className="text-sm"><span className="text-destructive">Product match requires verification.</span><br /><span className="text-muted-foreground">Suggested: {(it.products as { name: string } | null)?.name}</span></span>
                          : <Badge variant="outline">No match</Badge>}
                      </TableCell>
                      {cell("hsn", it.hsn ?? "—", false)}
                      {cell("quantity", it.quantity)}
                      {cell("free_quantity", it.free_quantity)}
                      {cell("unit", it.unit ?? "—", false)}
                      {cell("rate", it.rate)}
                      {cell("discount_amount", Number(it.discount_amount) || (it.discount_percent ? `${it.discount_percent}%` : 0))}
                      {cell("gst_percent", it.gst_percent)}
                      {cell("taxable_amount", formatINR(Number(it.taxable_amount)))}
                      {cell("total_amount", formatINR(Number(it.total_amount)))}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </section>

          {T && (
            <section className="ml-auto grid max-w-md gap-1 rounded-lg border bg-card p-4 text-sm">
              <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground"><span /> <span className="text-right">On bill</span><span className="text-right">Calculated</span></div>
              {([["Subtotal", "subtotal", "gross"], ["Discount", "discount", "discount"], ["Taxable", "taxable_amount", "taxable"], ["CGST", "cgst", null], ["SGST", "sgst", null], ["IGST", "igst", null], ["Cess", "cess", "cess"], ["Round off", "round_off", null], ["Grand total", "grand_total", "grand_total"]] as const).map(([label, k, ck]) => (
                <div key={k} className={cn("grid grid-cols-3 gap-2", k === "grand_total" && "border-t pt-1 font-semibold")}>
                  <span>{label}</span>
                  <span className="text-right tabular-nums"><Val f={T[k]} money /></span>
                  <span className="text-right tabular-nums text-muted-foreground">{ck ? formatINR(ex.validation.calculated[ck] ?? 0) : k === "cgst" ? `GST ${formatINR(ex.validation.calculated.gst ?? 0)}` : ""}</span>
                </div>
              ))}
            </section>
          )}
          <p className="text-xs text-muted-foreground">Figures highlighted in red were read with less than {LOW_CONFIDENCE}% confidence — check them against the bill.</p>
        </>
      )}
    </div>
  );
}
