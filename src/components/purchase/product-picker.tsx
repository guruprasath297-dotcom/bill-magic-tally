import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type ProductOpt = { id: string; name: string; sku: string | null; unit: string | null; current_stock: number; tally_stock_item_name?: string | null };

export function ProductPicker({ products, label, onPick, initialSearch }: { products: ProductOpt[]; label: string; onPick: (p: ProductOpt) => void; initialSearch?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs">{label}</Button></PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search products…" defaultValue={initialSearch} />
          <CommandList>
            <CommandEmpty>No product found. Use “Create”.</CommandEmpty>
            <CommandGroup>
              {products.map((p) => (
                <CommandItem key={p.id} value={`${p.name} ${p.sku ?? ""}`} onSelect={() => { onPick(p); setOpen(false); }}>
                  <div className="flex w-full justify-between gap-2"><span>{p.name}</span><span className="text-xs text-muted-foreground">{p.sku ?? ""} · {Number(p.current_stock)} {p.unit ?? ""}</span></div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export type NewProduct = { name: string; unit: string; hsn: string; gst_percent: number; purchase_rate: number };

export function CreateProductDialog({ initial, onCreate }: { initial: NewProduct; onCreate: (p: NewProduct) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setF(initial); }}>
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>Create</Button>
      <DialogContent>
        <DialogHeader><DialogTitle>Create product</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Label>Name</Label><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><Label>Unit</Label><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></div>
          <div><Label>HSN</Label><Input value={f.hsn} onChange={(e) => setF({ ...f, hsn: e.target.value })} /></div>
          <div><Label>GST %</Label><Input type="number" value={f.gst_percent} onChange={(e) => setF({ ...f, gst_percent: Number(e.target.value) || 0 })} /></div>
          <div><Label>Purchase rate</Label><Input type="number" value={f.purchase_rate} onChange={(e) => setF({ ...f, purchase_rate: Number(e.target.value) || 0 })} /></div>
        </div>
        <DialogFooter>
          <Button disabled={busy || !f.name.trim()} onClick={async () => { setBusy(true); try { await onCreate(f); setOpen(false); } finally { setBusy(false); } }}>Create product</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
