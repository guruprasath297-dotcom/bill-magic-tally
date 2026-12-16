import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, LoaderCircle, Plus } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { requestTallyMasterCreation } from "@/lib/tally.functions";

type MasterType = "STOCK_ITEM" | "LEDGER";
type CreatedMaster = {
  master_type: MasterType;
  name: string;
  master_name?: string;
  parent_group?: string | null;
  unit?: string | null;
  hsn_code?: string | null;
  gstin?: string | null;
};

export function PurchaseMasterCreation({
  companyId,
  purchaseId,
  masterType,
  initialName,
  initialUnit,
  initialHsn,
  initialGstin,
  onCreated,
}: {
  companyId: string;
  purchaseId: string;
  masterType: MasterType;
  initialName: string;
  initialUnit?: string | null;
  initialHsn?: string | null;
  initialGstin?: string | null;
  onCreated: (master: CreatedMaster) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState(initialName);
  const [unit, setUnit] = useState(initialUnit ?? "");
  const [hsn, setHsn] = useState(initialHsn ?? "");
  const [description, setDescription] = useState("");
  const [gstin, setGstin] = useState(initialGstin ?? "");
  const [address, setAddress] = useState("");
  const [state, setState] = useState("");
  const [phone, setPhone] = useState("");
  const [actionId, setActionId] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const createRequest = useServerFn(requestTallyMasterCreation);
  const queryClient = useQueryClient();
  const reportedId = useRef<string | null>(null);
  const label = masterType === "LEDGER" ? "Supplier Ledger" : "Stock Item";

  const actionQuery = useQuery({
    queryKey: ["tally-master-action", actionId],
    enabled: !!actionId,
    retry: 1,
    queryFn: async () => {
      if (!actionId) return null;
      const { data, error } = await supabase.from("tally_master_action_queue")
        .select("id, status, last_error, result").eq("id", actionId).eq("company_id", companyId).maybeSingle();
      if (error) throw error;
      return data;
    },
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "QUEUED" || status === "PROCESSING" ? 2_500 : false;
    },
  });

  useEffect(() => {
    const row = actionQuery.data;
    if (!row || row.status !== "CREATED" || reportedId.current === row.id) return;
    const result = row.result as { master?: CreatedMaster } | null;
    if (result?.master) {
      reportedId.current = row.id;
      onCreated(result.master);
      void queryClient.invalidateQueries({ queryKey: ["tally-master-picker", companyId] });
      void queryClient.invalidateQueries({ queryKey: ["tally-stock-options", companyId] });
      void queryClient.invalidateQueries({ queryKey: ["tally-ledger-options", companyId] });
    }
  }, [actionQuery.data, companyId, onCreated, queryClient]);

  async function approveCreation() {
    const trimmedName = name.trim();
    if (!trimmedName) return;
    setRequesting(true);
    try {
      const action = masterType === "STOCK_ITEM"
        ? {
          master_type: "STOCK_ITEM" as const,
          master_name: trimmedName,
          parent_group: "Primary" as const,
          unit: unit.trim(),
          ...(hsn.trim() ? { hsn_code: hsn.trim() } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
        }
        : {
          master_type: "LEDGER" as const,
          master_name: trimmedName,
          parent_group: "Sundry Creditors" as const,
          ...(gstin.trim() ? { gstin: gstin.trim().toUpperCase() } : {}),
          ...(address.trim() ? { address: address.trim() } : {}),
          ...(state.trim() ? { state: state.trim() } : {}),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
        };
      const requested = await createRequest({ data: { purchaseId, action } });
      setActionId(requested.actionId);
      reportedId.current = null;
      setExpanded(false);
      await queryClient.invalidateQueries({ queryKey: ["tally-master-action", requested.actionId] });
    } catch (error) {
      const message = error instanceof Error ? error.message : `Could not request the ${label.toLowerCase()} creation.`;
      toast.error(message);
    } finally {
      setRequesting(false);
    }
  }

  async function cancelQueuedRequest() {
    if (!actionId) return;
    const { data, error } = await supabase.from("tally_master_action_queue").delete()
      .eq("id", actionId).eq("company_id", companyId).eq("status", "QUEUED").select("id").maybeSingle();
    if (error || !data) {
      toast.error("The Bridge may have started processing this request, so it could not be cancelled.");
      return;
    }
    setActionId(null);
    reportedId.current = null;
    toast.success("Queued Tally creation cancelled.");
  }

  const status = actionQuery.data?.status;
  const actionMessage = actionQuery.data?.last_error;
  const completedMaster = (actionQuery.data?.result as { master?: CreatedMaster } | null | undefined)?.master;
  const heading = masterType === "LEDGER" ? "Create supplier Ledger in Tally" : "Create Stock Item in Tally";

  return (
    <div className="space-y-3 rounded-md border bg-muted/30 p-3">
      {status === "CREATED" ? (
        <Alert>
          <Check className="h-4 w-4" />
          <AlertTitle>TallyPrime confirmed {label}</AlertTitle>
          <AlertDescription>{completedMaster?.master_name ?? name} is ready to use for this purchase.</AlertDescription>
        </Alert>
      ) : status === "QUEUED" || status === "PROCESSING" ? (
        <Alert>
          <LoaderCircle className="h-4 w-4 animate-spin" />
          <AlertTitle>{status === "QUEUED" ? "Waiting for the Windows Bridge" : `Checking ${label} in TallyPrime`}</AlertTitle>
          <AlertDescription>The bill stays under review. PurchaseFlow will not confirm or post it until TallyPrime verifies this master.</AlertDescription>
        </Alert>
      ) : status === "FAILED" ? (
        <Alert variant="destructive">
          <AlertTitle>TallyPrime did not confirm the {label.toLowerCase()}</AlertTitle>
          <AlertDescription>{actionMessage ?? "No master was created. Review the details or select an existing Tally master."}</AlertDescription>
        </Alert>
      ) : null}

      {status === "QUEUED" && <Button type="button" size="sm" variant="outline" onClick={() => void cancelQueuedRequest()}>Cancel queued request</Button>}

      {!expanded && status !== "CREATED" && status !== "QUEUED" && status !== "PROCESSING" && (
        <Button type="button" size="sm" variant="outline" onClick={() => setExpanded(true)}>
          <Plus className="h-4 w-4" />{status === "FAILED" ? `Review and retry ${label}` : heading}
        </Button>
      )}

      {expanded && (
        <div className="space-y-3">
          <div>
            <h3 className="font-medium">{heading}</h3>
            <p className="mt-1 text-xs text-muted-foreground">Review these details. TallyPrime is checked for an existing match before anything is created.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`master-create-name-${purchaseId}-${masterType}`}>{masterType === "LEDGER" ? "Supplier Ledger name" : "Item Name"}</Label>
              <Input id={`master-create-name-${purchaseId}-${masterType}`} maxLength={200} required value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            {masterType === "STOCK_ITEM" ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={`master-create-unit-${purchaseId}`}>Units</Label>
                  <Input id={`master-create-unit-${purchaseId}`} maxLength={60} required value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="Must already exist in Tally" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`master-create-hsn-${purchaseId}`}>HSN Code</Label>
                  <Input id={`master-create-hsn-${purchaseId}`} maxLength={32} value={hsn} onChange={(event) => setHsn(event.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor={`master-create-description-${purchaseId}`}>Description</Label>
                  <Textarea id={`master-create-description-${purchaseId}`} maxLength={2000} rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">Tally group: Primary. The unit is verified in the selected Tally company; PurchaseFlow will not create units or groups.</p>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={`master-create-gstin-${purchaseId}`}>Supplier GSTIN</Label>
                  <Input id={`master-create-gstin-${purchaseId}`} maxLength={15} value={gstin} onChange={(event) => setGstin(event.target.value.toUpperCase())} placeholder="Optional" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`master-create-state-${purchaseId}`}>State</Label>
                  <Input id={`master-create-state-${purchaseId}`} maxLength={100} value={state} onChange={(event) => setState(event.target.value)} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor={`master-create-address-${purchaseId}`}>Address</Label>
                  <Input id={`master-create-address-${purchaseId}`} maxLength={250} value={address} onChange={(event) => setAddress(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`master-create-phone-${purchaseId}`}>Phone</Label>
                  <Input id={`master-create-phone-${purchaseId}`} maxLength={40} value={phone} onChange={(event) => setPhone(event.target.value)} />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">Tally group: Sundry Creditors. This creates a Tally Ledger only; no local supplier record is created.</p>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void approveCreation()} disabled={requesting || !name.trim() || (masterType === "STOCK_ITEM" && !unit.trim())}>
              {requesting ? <><LoaderCircle className="h-4 w-4 animate-spin" />Sending approval…</> : <><Check className="h-4 w-4" />Approve and create in Tally</>}
            </Button>
            <Button type="button" variant="outline" onClick={() => setExpanded(false)} disabled={requesting}>Cancel</Button>
          </div>
          <p className="text-xs text-muted-foreground">Your bill remains under review while the Windows Bridge verifies the result. Posting is blocked until TallyPrime confirms this master.</p>
        </div>
      )}
    </div>
  );
}