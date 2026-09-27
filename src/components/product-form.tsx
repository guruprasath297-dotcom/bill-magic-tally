import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field } from "@/components/supplier-form";
import { useMembership } from "@/lib/company";
import { GST_RATES, UNITS, blankToNull, friendlyDbError } from "@/lib/masters";

type Product = Tables<"products">;
const empty = {
  name: "", sku: "", barcode: "", hsn: "", category: "", brand: "", unit: "PCS",
  purchase_rate: "0", selling_rate: "0", gst_percent: "18", current_stock: "0", minimum_stock: "0",
  tally_stock_item_name: "", active: true,
};

export function ProductForm({ open, onOpenChange, product }: { open: boolean; onOpenChange: (o: boolean) => void; product?: Product | null }) {
  const { data: m } = useMembership();
  const qc = useQueryClient();
  const [f, setF] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setF(product ? {
      name: product.name, sku: product.sku ?? "", barcode: product.barcode ?? "", hsn: product.hsn ?? "",
      category: product.category ?? "", brand: product.brand ?? "", unit: product.unit ?? "PCS",
      purchase_rate: String(product.purchase_rate), selling_rate: String(product.selling_rate),
      gst_percent: String(product.gst_percent), current_stock: String(product.current_stock),
      minimum_stock: String(product.minimum_stock), tally_stock_item_name: product.tally_stock_item_name ?? "", active: product.active,
    } : empty);
  }, [open, product]);

  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!f.name.trim()) errs["name"] = "Product name is required.";
    const nums = ["purchase_rate", "selling_rate", "gst_percent", "current_stock", "minimum_stock"] as const;
    for (const k of nums) {
      const n = Number(f[k]);
      if (f[k].trim() === "" || Number.isNaN(n) || n < 0) errs[k] = "Enter a number 0 or above.";
    }
    if (Number(f.gst_percent) > 100) errs["gst_percent"] = "GST can't exceed 100%.";
    if (f.hsn.trim() && !/^[0-9]{4,8}$/.test(f.hsn.trim())) errs["hsn"] = "HSN should be 4–8 digits.";
    setErrors(errs);
    if (Object.keys(errs).length || !m?.company) return;

    const row = {
      name: f.name.trim(), sku: blankToNull(f.sku), barcode: blankToNull(f.barcode), hsn: blankToNull(f.hsn),
      category: blankToNull(f.category), brand: blankToNull(f.brand), unit: f.unit,
      purchase_rate: Number(f.purchase_rate), selling_rate: Number(f.selling_rate), gst_percent: Number(f.gst_percent),
      current_stock: Number(f.current_stock), minimum_stock: Number(f.minimum_stock),
      tally_stock_item_name: blankToNull(f.tally_stock_item_name), active: f.active,
    };
    setBusy(true);
    const { error } = product
      ? await supabase.from("products").update(row).eq("id", product.id)
      : await supabase.from("products").insert({ ...row, company_id: m.company.id });
    setBusy(false);
    const msg = friendlyDbError(error, "This product already exists.");
    if (msg) { toast.error(msg); return; }
    toast.success(product ? "Product updated." : "Product added.");
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["product"] });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{product ? "Edit product" : "Add product"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-3" noValidate>
          <Field label="Product name *" error={errors["name"]} className="sm:col-span-3"><Input value={f.name} onChange={set("name")} /></Field>
          <Field label="SKU"><Input value={f.sku} onChange={set("sku")} /></Field>
          <Field label="Barcode"><Input value={f.barcode} onChange={set("barcode")} /></Field>
          <Field label="HSN" error={errors["hsn"]}><Input inputMode="numeric" value={f.hsn} onChange={set("hsn")} /></Field>
          <Field label="Category"><Input value={f.category} onChange={set("category")} /></Field>
          <Field label="Brand"><Input value={f.brand} onChange={set("brand")} /></Field>
          <Field label="Unit">
            <Select value={f.unit} onValueChange={(v) => setF({ ...f, unit: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                {!UNITS.includes(f.unit as (typeof UNITS)[number]) && f.unit && <SelectItem value={f.unit}>{f.unit}</SelectItem>}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Purchase rate (₹)" error={errors["purchase_rate"]}><Input type="number" step="0.01" min="0" value={f.purchase_rate} onChange={set("purchase_rate")} /></Field>
          <Field label="Selling rate (₹)" error={errors["selling_rate"]}><Input type="number" step="0.01" min="0" value={f.selling_rate} onChange={set("selling_rate")} /></Field>
          <Field label="GST %" error={errors["gst_percent"]}>
            <Select value={f.gst_percent} onValueChange={(v) => setF({ ...f, gst_percent: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {GST_RATES.map((g) => <SelectItem key={g} value={String(g)}>{g}%</SelectItem>)}
                {!GST_RATES.map(String).includes(f.gst_percent) && <SelectItem value={f.gst_percent}>{f.gst_percent}%</SelectItem>}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Current stock" error={errors["current_stock"]}><Input type="number" step="0.001" min="0" value={f.current_stock} onChange={set("current_stock")} /></Field>
          <Field label="Minimum stock" error={errors["minimum_stock"]}><Input type="number" step="0.001" min="0" value={f.minimum_stock} onChange={set("minimum_stock")} /></Field>
          <Field label="Tally stock item name"><Input value={f.tally_stock_item_name} onChange={set("tally_stock_item_name")} /></Field>
          <div className="flex items-center gap-3 sm:col-span-3">
            <Switch id="prod-active" checked={f.active} onCheckedChange={(v) => setF({ ...f, active: v })} />
            <Label htmlFor="prod-active">Active</Label>
          </div>
          <DialogFooter className="sm:col-span-3">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save product"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
