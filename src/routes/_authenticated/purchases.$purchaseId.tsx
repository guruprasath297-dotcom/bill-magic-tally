import { tallyLabel } from "@/lib/tally-status";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, Ban, FileText, RefreshCw, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/empty-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ProcessingPanel } from "@/components/scan/processing-panel";
import { VerifyEditor, type EditorInit, type Row, type TaxType, type Totals } from "@/components/purchase/verify-editor";
import { processPurchaseInvoice } from "@/lib/invoice-processing.functions";
import { formatINR, useMembership } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";
import { MasterResolutionPanel, type MasterResolution } from "@/components/tally/master-resolution";
import { rankTallyMasterMatches } from "@/lib/tally/master-matching";
import { isCurrentTallyMasterSnapshot } from "@/lib/tally/master-search";
import { findLinkedPurchaseFlowSupplier } from "@/lib/tally/supplier-matching";
import { PurchaseSyncDiagnosticPanel } from "@/components/tally/purchase-sync-diagnostic";
import { TALLY_SYNC_DIAGNOSTIC_LABELS, type TallySyncDiagnosticStatus } from "@/lib/tally/sync-diagnostics";

export const Route = createFileRoute("/_authenticated/purchases/$purchaseId")({
  head: () => ({
    meta: [
      { title: `Purchase — ${APP_NAME}` },
      { name: "description", content: "Verify, confirm and review a purchase bill." },
      { property: "og:title", content: `Purchase — ${APP_NAME}` },
      { property: "og:description", content: "Verify, confirm and review a purchase bill." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PurchaseDetail,
});

const EDITABLE = ["DRAFT", "PENDING_REVIEW", "AI_PROCESSING_FAILED"];
const ACTION_LABEL: Record<string, string> = {
  BILL_UPLOADED: "Bill uploaded", AI_PROCESSED: "AI processed", AI_PROCESSING_FAILED: "AI reading failed", PURCHASE_EDITED: "Purchase edited",
  PURCHASE_CONFIRMED: "Purchase confirmed", STOCK_UPDATED: "Stock updated", PURCHASE_CANCELLED: "Purchase cancelled",
};
type F = { value: string | number | null; confidence: number };
type Ex = { ai?: Record<string, F> & { tax_type?: TaxType; totals?: Record<string, F> }; supplier_match?: { supplier_id: string | null; name: string | null; method: string; status?: string; name_match?: boolean | null; tally_ledger_name?: string | null; tally_supplier_gstin?: string | null }; supplier_gstin?: string | null } | null;

function readMasterResolution(value: unknown): MasterResolution | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = (value as Record<string, unknown>)["master_resolution"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if ((entry["master_type"] !== "STOCK_ITEM" && entry["master_type"] !== "LEDGER") ||
      (entry["status"] !== "NOT_FOUND" && entry["status"] !== "CREATE_FAILED") ||
      typeof entry["requested_name"] !== "string" || typeof entry["message"] !== "string") return null;
  return {
    master_type: entry["master_type"], status: entry["status"],
    requested_name: entry["requested_name"], message: entry["message"],
    source_id: typeof entry["source_id"] === "string" ? entry["source_id"] : null,
    source_kind: entry["source_kind"] === "STOCK_ITEM" || entry["source_kind"] === "SUPPLIER" || entry["source_kind"] === "DEFAULT_LEDGER" ? entry["source_kind"] : "UNKNOWN",
    suggestions: Array.isArray(entry["suggestions"]) ? entry["suggestions"].flatMap((raw): MasterResolution["suggestions"] => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
      const suggestion = raw as Record<string, unknown>;
      if (typeof suggestion["name"] !== "string") return [];
      return [{
        name: suggestion["name"],
        ...(typeof suggestion["unit"] === "string" ? { unit: suggestion["unit"] } : {}),
        ...(typeof suggestion["parent_group"] === "string" ? { parent_group: suggestion["parent_group"] } : {}),
        ...(typeof suggestion["gstin"] === "string" ? { gstin: suggestion["gstin"] } : {}),
      }];
    }) : [],
  };
}

function PurchaseDetail() {
  const { purchaseId } = Route.useParams();
  const qc = useQueryClient();
  const { data: m } = useMembership();
  const canWrite = !!m?.roles.some((r) => r !== "VIEWER");
  const process = useServerFn(processPurchaseInvoice);
  const [running, setRunning] = useState(false);

  const q = useQuery({
    queryKey: ["purchase", purchaseId],
    queryFn: async () => {
      const [inv, items, files, moves, audit, log, tallyQueue, tallyDiagnostics] = await Promise.all([
        supabase.from("purchase_invoices").select("*, suppliers(name, gstin, address, state, phone)").eq("id", purchaseId).single(),
        supabase.from("purchase_items").select("*, products(name, unit, hsn, gst_percent, tally_stock_item_name)").eq("purchase_id", purchaseId).order("line_number"),
        supabase.from("purchase_invoice_files").select("storage_path, mime_type, file_name, page_number").eq("purchase_id", purchaseId).order("page_number"),
        supabase.from("stock_movements").select("id, movement_type, quantity, balance_before, balance_after, created_at, products(name)").eq("purchase_id", purchaseId).order("created_at"),
        supabase.from("audit_logs").select("id, action, metadata, created_at, user_id").eq("entity_id", purchaseId).order("created_at", { ascending: false }),
        supabase.from("ai_processing_logs").select("error").eq("purchase_id", purchaseId).order("created_at", { ascending: false }).limit(1),
        supabase.from("tally_sync_queue").select("status, tally_response, last_error, updated_at, attempts").eq("purchase_id", purchaseId).maybeSingle(),
        supabase.from("tally_purchase_sync_diagnostics").select("*").eq("purchase_id", purchaseId).order("attempt_number", { ascending: false }),
      ]);
      if (inv.error) throw inv.error;
      if (tallyQueue.error) throw tallyQueue.error;
      if (tallyDiagnostics.error) throw tallyDiagnostics.error;
      const paths = (files.data ?? []).map((f) => f.storage_path);
      const signed = paths.length ? (await supabase.storage.from("purchase-invoices").createSignedUrls(paths, 3600)).data ?? [] : [];
      return {
        inv: inv.data, items: items.data ?? [], moves: moves.data ?? [], audit: audit.data ?? [], lastError: log.data?.[0]?.error ?? null,
        tallyQueue: tallyQueue.data, tallyDiagnostics: tallyDiagnostics.data ?? [],
        files: (files.data ?? []).map((f, i) => ({ ...f, url: signed[i]?.signedUrl ?? null })),
      };
    },
  });
  const companyId = m?.company?.id;
  const suppliersQ = useQuery({
    queryKey: ["supplier-options", companyId], enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("id, name, gstin, tally_ledger_name, phone, email, address, state").eq("active", true).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const productsQ = useQuery({
    queryKey: ["product-options", companyId], enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("id, name, sku, unit, current_stock, tally_stock_item_name").eq("active", true).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const tallySourceQ = useQuery({
    queryKey: ["tally-selected-master-source", companyId],
    enabled: !!companyId,
    staleTime: 10_000,
    queryFn: async () => {
      if (!companyId) return { selectedCompanyName: null, hasCurrentSnapshot: false, lastSuccessfulAt: null, latestSyncStatus: null, latestSyncError: null };
      const [settings, lastSuccessful, latestRun] = await Promise.all([
        supabase.from("tally_settings").select("tally_company_name").eq("company_id", companyId).maybeSingle(),
        supabase.from("tally_master_sync_runs").select("source_company, completed_at")
          .eq("company_id", companyId).eq("status", "COMPLETED")
          .order("completed_at", { ascending: false }).limit(1).maybeSingle(),
        supabase.from("tally_master_sync_runs").select("status, error_message")
          .eq("company_id", companyId).order("started_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (settings.error) console.error("Could not read the selected Tally company", settings.error);
      if (lastSuccessful.error) console.error("Could not verify the last successful Tally master sync", lastSuccessful.error);
      if (settings.error) throw settings.error;
      if (lastSuccessful.error) throw lastSuccessful.error;
      if (latestRun.error) throw latestRun.error;
      const selectedCompanyName = settings.data?.tally_company_name?.trim() || null;
      const syncedCompanyName = lastSuccessful.data?.source_company?.trim() || null;
      return {
        selectedCompanyName,
        hasCurrentSnapshot: isCurrentTallyMasterSnapshot(selectedCompanyName, syncedCompanyName),
        lastSuccessfulAt: lastSuccessful.data?.completed_at ?? null,
        latestSyncStatus: latestRun.data?.status ?? null,
        latestSyncError: latestRun.data?.error_message ?? null,
      };
    },
  });
  const mappedStockNames = [...new Set((q.data?.items ?? []).flatMap((item) => {
    const product = item.products as { tally_stock_item_name: string | null } | null;
    return product?.tally_stock_item_name ? [product.tally_stock_item_name] : [];
  }))];
  const tallyStockItemsQ = useQuery({
    queryKey: ["tally-stock-options", companyId, mappedStockNames], enabled: !!companyId && !!q.data && tallySourceQ.isSuccess,
    queryFn: async () => {
      if (!companyId) return [];
      if (!tallySourceQ.data?.hasCurrentSnapshot) return [];
      const { data, error } = await supabase.from("tally_stock_items").select("name, base_unit, parent_group, hsn_code, gst_rate")
        .eq("company_id", companyId).eq("is_active", true).order("name").limit(200);
      if (error) { console.error("Could not load active Tally Stock Items", error); throw error; }
      const merged = new Map((data ?? []).map((row) => [row.name, row]));
      if (mappedStockNames.length) {
        const mapped = await supabase.from("tally_stock_items").select("name, base_unit, parent_group, hsn_code, gst_rate")
          .eq("company_id", companyId).eq("is_active", true).in("name", mappedStockNames);
        if (mapped.error) { console.error("Could not validate saved Tally Stock Item mappings", mapped.error); throw mapped.error; }
        for (const row of mapped.data ?? []) merged.set(row.name, row);
      }
      return [...merged.values()].map((row) => ({ ...row, gst_rate: row.gst_rate == null ? null : Number(row.gst_rate) }));
    },
  });
  const queryExtraction = q.data?.inv.extraction as unknown as Ex;
  const selectedSupplierLedgerName = q.data?.inv.tally_supplier_ledger_name
    ?? queryExtraction?.supplier_match?.tally_ledger_name
    ?? null;
  const tallyLedgersQ = useQuery({
    queryKey: ["tally-ledger-options", companyId, selectedSupplierLedgerName], enabled: !!companyId && !!q.data && !!suppliersQ.data && tallySourceQ.isSuccess,
    queryFn: async () => {
      if (!companyId) return [];
      if (!tallySourceQ.data?.hasCurrentSnapshot) return [];
      const { data, error } = await supabase.from("tally_ledgers").select("name, parent_group, gstin")
        .eq("company_id", companyId).eq("is_active", true).ilike("parent_group", "SUNDRY CREDITORS").order("name").limit(200);
      if (error) { console.error("Could not load active Tally Ledgers", error); throw error; }
      const merged = new Map((data ?? []).map((row) => [row.name, row]));
      if (selectedSupplierLedgerName) {
        const mapped = await supabase.from("tally_ledgers").select("name, parent_group, gstin")
          .eq("company_id", companyId).eq("is_active", true).ilike("parent_group", "SUNDRY CREDITORS").eq("name", selectedSupplierLedgerName).maybeSingle();
        if (mapped.error) { console.error("Could not validate the saved Tally Ledger mapping", mapped.error); throw mapped.error; }
        if (mapped.data) merged.set(mapped.data.name, mapped.data);
      }
      return [...merged.values()];
    },
  });

  const refresh = () => { q.refetch(); qc.invalidateQueries({ queryKey: ["purchases"] }); qc.invalidateQueries({ queryKey: ["dashboard-stats"] }); };

  async function runAI() {
    setRunning(true);
    try {
      const r = await process({ data: { purchaseId } });
      if (r.ok) toast.success("Bill details read. Please verify."); else toast.error(r.error);
    } catch (e) { toast.error((e as Error).message); }
    finally { setRunning(false); refresh(); }
  }
  async function cancel() {
    const { error } = await supabase.rpc("cancel_purchase", { _purchase: purchaseId });
    if (error) toast.error(error.message); else { toast.success("Purchase cancelled."); refresh(); }
  }

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.error || !q.data) return <Alert variant="destructive"><AlertTitle>Couldn't load this purchase</AlertTitle></Alert>;
  const { inv, items, files, moves, audit, lastError, tallyQueue, tallyDiagnostics } = q.data;
  const ex = inv.extraction as unknown as Ex;
  const editable = canWrite && EDITABLE.includes(inv.status);
  const supplier = inv.suppliers as { name: string; gstin: string | null } | null;
  const masterResolution = readMasterResolution(tallyQueue?.tally_response);
  const sourceItem = masterResolution?.master_type === "STOCK_ITEM"
    ? items.find((item) => item.product_id === masterResolution.source_id) ?? null
    : null;
  const sourceProduct = sourceItem?.products as { unit: string | null; hsn: string | null; gst_percent: number } | null;
  const supplierDetails = inv.suppliers as { name: string; gstin: string | null; address: string | null; state: string | null; phone: string | null; email?: string | null } | null;

  const savedLedgerName = inv.tally_supplier_ledger_name
    ?? ex?.supplier_match?.tally_ledger_name
    ?? null;
  const latestSyncDiagnostic = ["READY", "SYNCING"].includes(tallyQueue?.status ?? "") ? null : tallyDiagnostics[0];
  const displayedTallyStatus = latestSyncDiagnostic
    ? TALLY_SYNC_DIAGNOSTIC_LABELS[latestSyncDiagnostic.status as TallySyncDiagnosticStatus]
    : tallyLabel(inv.tally_status);
  const activeTallyLedger = tallyLedgersQ.data?.find((row) => row.name === savedLedgerName) ?? null;
  const linkedSupplier = activeTallyLedger ? findLinkedPurchaseFlowSupplier(activeTallyLedger, suppliersQ.data ?? []) : null;
  const init: EditorInit | null = m?.company ? {
    companyId: m.company.id, purchaseId,
    header: {
      supplier_id: linkedSupplier?.id ?? null,
      tally_ledger_name: activeTallyLedger?.name ?? null,
      tally_supplier_gstin: inv.tally_supplier_gstin ?? activeTallyLedger?.gstin ?? null,
      stale_tally_ledger_name: savedLedgerName && !activeTallyLedger ? savedLedgerName : null,
      invoice_number: inv.invoice_number ?? "", invoice_date: inv.invoice_date ?? "", due_date: inv.due_date ?? "",
      tax_type: ex?.ai?.tax_type ?? (Number(inv.igst) > 0 ? "IGST" : "CGST_SGST"),
    },
    rows: items.map((it): Row => {
      const product = it.products as { name: string; tally_stock_item_name: string | null } | null;
      const previousMapping = product?.tally_stock_item_name ?? null;
      const activeMapping = previousMapping && tallyStockItemsQ.data?.some((master) => master.name === previousMapping) ? previousMapping : null;
      return {
        key: it.id, id: it.id, product_id: it.product_id, product_name: product?.name ?? null, raw_product_name: it.raw_product_name,
        tally_stock_item_name: activeMapping,
        previous_tally_stock_item_name: previousMapping && !activeMapping ? previousMapping : null,
        hsn: it.hsn, unit: it.unit, quantity: Number(it.quantity), free_quantity: Number(it.free_quantity), rate: Number(it.rate),
        discount_amount: Number(it.discount_amount) || (Number(it.discount_percent) ? Math.round(Number(it.quantity) * Number(it.rate) * Number(it.discount_percent)) / 100 : 0),
        discount_percent: Number(it.discount_percent), gst_percent: Number(it.gst_percent), cgst_amount: Number(it.cgst_amount), sgst_amount: Number(it.sgst_amount),
        igst_amount: Number(it.igst_amount), cess_amount: Number(it.cess_amount), taxable_amount: Number(it.taxable_amount), total_amount: Number(it.total_amount),
        conf: it.manually_verified ? {} : ((it.field_confidence ?? {}) as Record<string, number>), match_status: it.match_status,
      };
    }),
    totals: { subtotal: Number(inv.subtotal), discount: Number(inv.discount), taxable_amount: Number(inv.taxable_amount), cgst: Number(inv.cgst), sgst: Number(inv.sgst), igst: Number(inv.igst), cess: Number(inv.cess), round_off: Number(inv.round_off), grand_total: Number(inv.grand_total) } as Totals,
    headerConf: Object.fromEntries([
      ...(["supplier_name", "supplier_gstin", "invoice_number", "invoice_date", "due_date"] as const).map((k) => [k, ex?.ai?.[k]?.confidence ?? 100]),
      ...Object.entries(ex?.ai?.totals ?? {}).map(([k, f]) => [`t.${k}`, f.confidence]),
    ]),
    extracted: { supplier_name: (ex?.ai?.["supplier_name"]?.value as string | null) ?? null, gstin: ex?.supplier_gstin ?? null },
    supplierHint: ex?.supplier_match ? {
      supplier_id: ex.supplier_match.supplier_id,
      name: ex.supplier_match.name,
      method: ex.supplier_match.name_match === false ? "NAME_MISMATCH" : ex.supplier_match.status === "MATCHED"
        ? (ex.supplier_match.method ?? "MATCHED")
        : ex.supplier_match.status
        ?? (ex.supplier_match.tally_ledger_name ? "MATCHED" : tallySourceQ.data?.hasCurrentSnapshot ? (ex.supplier_gstin ? "NOT_FOUND" : "GSTIN_UNAVAILABLE") : "SNAPSHOT_UNAVAILABLE"),
    } : { supplier_id: null, name: null, method: tallySourceQ.data?.hasCurrentSnapshot ? (ex?.supplier_gstin ? "NOT_FOUND" : "GSTIN_UNAVAILABLE") : "SNAPSHOT_UNAVAILABLE" },
  } : null;
  const tallyMasterQueryError = tallySourceQ.error || tallyStockItemsQ.error || tallyLedgersQ.error;
  const tallyMasterOptionsReady = tallySourceQ.isSuccess && tallyStockItemsQ.data !== undefined && tallyLedgersQ.data !== undefined;

  return (
    <div className="space-y-6">
      <Link to="/purchases" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Purchases</Link>
      <PageHeader
        title={inv.invoice_number ? `Invoice ${inv.invoice_number}` : "Purchase bill"}
        description={editable ? "Check every value against the bill, then confirm." : `${inv.tally_supplier_ledger_name ?? supplier?.name ?? "No supplier"} · ${inv.invoice_date ?? "no date"}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={inv.status === "CONFIRMED" ? "default" : inv.status === "CANCELLED" || inv.status === "AI_PROCESSING_FAILED" ? "destructive" : "secondary"}>{inv.status.replace(/_/g, " ")}</Badge>
            <Badge variant={latestSyncDiagnostic?.status === "VERIFICATION_REQUIRED" || inv.tally_status === "FAILED" ? "destructive" : "outline"}>Tally: {displayedTallyStatus}</Badge>
            {editable && <Button variant="outline" size="sm" onClick={runAI} disabled={running}>{ex ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />} {ex ? "Read again" : "Read with AI"}</Button>}
            {canWrite && inv.status !== "CANCELLED" && !["SYNCED", "SYNCING"].includes(inv.tally_status) && (
              <AlertDialog>
                <AlertDialogTrigger asChild><Button variant="ghost" size="sm" className="text-destructive"><Ban className="h-4 w-4" /> Cancel purchase</Button></AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader><AlertDialogTitle>Cancel this purchase?</AlertDialogTitle>
                    <AlertDialogDescription>{inv.status === "CONFIRMED" ? "The stock added by this purchase will be reversed and recorded." : "It will be marked as cancelled."}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter><AlertDialogCancel>Keep</AlertDialogCancel><AlertDialogAction onClick={cancel}>Cancel purchase</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        }
      />

      {running && <ProcessingPanel stage={1} aiRunning />}
      {tallyQueue?.status === "WAITING_FOR_MASTER_RESOLUTION" && masterResolution && (
        <MasterResolutionPanel
          purchaseId={purchaseId}
          resolution={masterResolution}
          canResolve={canWrite}
          stockSource={sourceItem ? {
            unit: sourceProduct?.unit ?? sourceItem.unit,
            hsn: sourceItem.hsn ?? sourceProduct?.hsn ?? null,
            gst_percent: sourceProduct?.gst_percent == null ? null : Number(sourceProduct.gst_percent),
          } : null}
          supplierSource={supplierDetails}
          onResolved={() => { refresh(); void qc.invalidateQueries({ queryKey: ["tally"] }); }}
        />
      )}
      {(inv.status === "CONFIRMED" || tallyDiagnostics.length > 0 || tallyQueue?.status === "FAILED") && <PurchaseSyncDiagnosticPanel
        diagnostics={tallyDiagnostics}
        queueStatus={tallyQueue?.status ?? null}
        legacyResponse={tallyQueue?.tally_response ?? null}
        legacyError={tallyQueue?.status === "FAILED" && !tallyDiagnostics.length ? tallyQueue.last_error : null}
        legacyAttemptNumber={tallyQueue?.attempts ?? null}
        legacyUpdatedAt={tallyQueue?.updated_at ?? null}
      />}
      {inv.status === "AI_PROCESSING_FAILED" && !running && (
        <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>AI couldn't read this bill</AlertTitle><AlertDescription>{lastError ?? "Unknown error."} You can try again or enter the details below manually.</AlertDescription></Alert>
      )}

      <div className="grid gap-6 2xl:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          {editable && tallySourceQ.data && !tallySourceQ.data.hasCurrentSnapshot && (
            <Alert className="mb-4">
              <AlertTitle>No verified Tally master snapshot for the selected company</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                {tallySourceQ.data.selectedCompanyName
                  ? `Sync Tally Data for ${tallySourceQ.data.selectedCompanyName} before choosing Stock Items or Ledgers.`
                  : "Select a TallyPrime company and synchronize its masters before choosing Stock Items or Ledgers."}
                <Link to="/tally" className="font-medium text-primary underline">Open Tally Data</Link>
              </AlertDescription>
            </Alert>
          )}
          {editable && tallySourceQ.data?.hasCurrentSnapshot && tallySourceQ.data.latestSyncStatus === "FAILED" && (
            <Alert className="mb-4">
              <AlertTitle>Using the last successful Tally supplier list</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                The latest refresh failed{tallySourceQ.data.lastSuccessfulAt ? `; this list was last successfully received ${new Date(tallySourceQ.data.lastSuccessfulAt).toLocaleString("en-IN")}` : ""}. Verify the selected Ledger in TallyPrime before confirming.
                {tallySourceQ.data.latestSyncError && <span className="w-full">Latest refresh: {tallySourceQ.data.latestSyncError}</span>}
                <Link to="/tally" className="font-medium text-primary underline">Open Tally Data</Link>
              </AlertDescription>
            </Alert>
          )}
          {editable && tallyMasterQueryError && (
            <Alert variant="destructive" className="mb-4">
              <AlertTitle>Could not load Tally master data</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                The current Tally company or saved master mappings could not be verified. The error was recorded in the browser log.
                <Button type="button" size="sm" variant="outline" onClick={() => { void Promise.all([tallySourceQ.refetch(), tallyStockItemsQ.refetch(), tallyLedgersQ.refetch()]); }}>Retry</Button>
              </AlertDescription>
            </Alert>
          )}
          {!running && editable && init && suppliersQ.data && productsQ.data && tallyMasterOptionsReady && !tallyMasterQueryError ? (
            <VerifyEditor key={inv.updated_at} init={init} suppliers={suppliersQ.data} products={productsQ.data.map((p) => ({ ...p, current_stock: Number(p.current_stock) }))}
              tallyStockItems={tallyStockItemsQ.data ?? []} tallyLedgers={tallyLedgersQ.data ?? []}
              selectedTallyCompany={tallySourceQ.data?.selectedCompanyName ?? null}
              hasSelectedTallySnapshot={tallySourceQ.data?.hasCurrentSnapshot ?? false}
              onSaved={refresh} onProductCreated={() => productsQ.refetch()} />
          ) : !editable ? (
            <div className="space-y-6">
              <section className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-4 text-sm">
                <div><p className="text-xs text-muted-foreground">Tally Supplier Ledger</p>{inv.supplier_id ? <Link to="/suppliers/$supplierId" params={{ supplierId: inv.supplier_id }} className="font-medium text-primary hover:underline">{inv.tally_supplier_ledger_name ?? supplier?.name ?? "—"}</Link> : <span className="font-medium">{inv.tally_supplier_ledger_name ?? "—"}</span>}</div>
                <div><p className="text-xs text-muted-foreground">GSTIN</p>{inv.tally_supplier_gstin ?? supplier?.gstin ?? "—"}</div>
                <div><p className="text-xs text-muted-foreground">Invoice date</p>{inv.invoice_date ?? "—"}</div>
                <div><p className="text-xs text-muted-foreground">Due date</p>{inv.due_date ?? "—"}</div>
              </section>
              <section className="overflow-x-auto rounded-lg border bg-card">
                <Table>
                  <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Free</TableHead><TableHead>Unit</TableHead><TableHead className="text-right">Rate</TableHead><TableHead className="text-right">Discount</TableHead><TableHead className="text-right">GST %</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                  <TableBody>{items.map((it) => (
                    <TableRow key={it.id}>
                      <TableCell>{it.product_id ? <Link to="/products/$productId" params={{ productId: it.product_id }} className="hover:underline">{(it.products as { name: string } | null)?.name}</Link> : it.raw_product_name}</TableCell>
                      <TableCell className="text-right tabular-nums">{Number(it.quantity)}</TableCell><TableCell className="text-right tabular-nums">{Number(it.free_quantity)}</TableCell>
                      <TableCell>{it.unit ?? "—"}</TableCell><TableCell className="text-right tabular-nums">{formatINR(Number(it.rate))}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatINR(Number(it.discount_amount))}</TableCell><TableCell className="text-right">{Number(it.gst_percent)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatINR(Number(it.total_amount))}</TableCell>
                    </TableRow>))}</TableBody>
                </Table>
              </section>
              <section className="ml-auto grid max-w-sm gap-1 rounded-lg border bg-card p-4 text-sm">
                {([["Subtotal", inv.subtotal], ["Discount", inv.discount], ["Taxable Amount", inv.taxable_amount], ["CGST", inv.cgst], ["SGST", inv.sgst], ["IGST", inv.igst], ["Cess", inv.cess], ["Round Off", inv.round_off]] as const).map(([l, v]) => (
                  <div key={l} className="flex justify-between"><span>{l}</span><span className="tabular-nums">{formatINR(Number(v))}</span></div>))}
                <div className="flex justify-between border-t pt-1 font-semibold"><span>Grand Total</span><span className="tabular-nums">{formatINR(Number(inv.grand_total))}</span></div>
              </section>
            </div>
          ) : tallyMasterQueryError ? null : <p className="text-sm text-muted-foreground">Loading…</p>}
        </div>

        <aside className="space-y-6">
          <section className="rounded-lg border bg-card p-3">
            <h2 className="mb-2 font-semibold">Original invoice</h2>
            {files.length ? files.map((f) => f.url && (
              f.mime_type.startsWith("image/")
                ? <a key={f.storage_path} href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={`Bill page ${f.page_number}`} loading="lazy" decoding="async" className="mb-2 max-h-96 w-full rounded border object-contain 2xl:max-h-none" /></a>
                : <a key={f.storage_path} href={f.url} target="_blank" rel="noreferrer" className="mb-2 flex items-center gap-2 text-sm text-primary hover:underline"><FileText className="h-4 w-4" />{f.file_name ?? `Page ${f.page_number}`} (PDF)</a>
            )) : <p className="text-sm text-muted-foreground">No bill file.</p>}
          </section>
          <section className="rounded-lg border bg-card p-3">
            <h2 className="mb-2 font-semibold">Stock movements</h2>
            {moves.length ? <ul className="space-y-1 text-sm">{moves.map((mv) => (
              <li key={mv.id} className="flex justify-between gap-2"><span className="truncate">{(mv.products as { name: string } | null)?.name} <span className="text-xs text-muted-foreground">{mv.movement_type}</span></span><span className="whitespace-nowrap tabular-nums">{Number(mv.balance_before)} → {Number(mv.balance_after)}</span></li>
            ))}</ul> : <p className="text-sm text-muted-foreground">Stock updates after confirmation.</p>}
          </section>
          <section className="rounded-lg border bg-card p-3">
            <h2 className="mb-2 font-semibold">History</h2>
            <ol className="space-y-2 text-sm">{audit.map((a) => (
              <li key={a.id}><div className="font-medium">{ACTION_LABEL[a.action] ?? a.action}</div><div className="text-xs text-muted-foreground">{new Date(a.created_at).toLocaleString("en-IN")}</div></li>
            ))}{!audit.length && <li className="text-muted-foreground">No history yet.</li>}</ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
