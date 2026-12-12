import { useMemo, useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { rankTallyMasterMatches, type TallyMasterOption } from "@/lib/tally/master-matching";

export type TallyMasterPickerOption = TallyMasterOption & {
  base_unit?: string | null;
  parent_group?: string | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  gstin?: string | null;
};

export function TallyMasterPicker({
  options,
  selectedName,
  placeholder,
  searchPlaceholder,
  onSelect,
}: {
  options: TallyMasterPickerOption[];
  selectedName: string | null;
  placeholder: string;
  searchPlaceholder: string;
  onSelect: (name: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const matches = useMemo(() => rankTallyMasterMatches(search, options, 100), [options, search]);
  const filtered = search.trim()
    ? (matches.exact ? [matches.exact] : matches.suggestions.map((match) => match.master))
    : options.slice(0, 100);

  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={(value) => { setOpen(value); if (!value) setSearch(""); }}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="h-8 min-w-0 flex-1 justify-between px-2 text-xs">
            <span className="truncate">{selectedName ?? placeholder}</span>
            <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={search} onValueChange={setSearch} placeholder={searchPlaceholder} />
            <CommandList>
              {!filtered.length && <CommandEmpty>No synchronized Tally master found.</CommandEmpty>}
              <CommandGroup>
                {filtered.map((option) => (
                  <CommandItem key={option.name} value={option.name} onSelect={() => { onSelect(option.name); setOpen(false); setSearch(""); }}>
                    <Check className={`mr-2 h-4 w-4 ${selectedName === option.name ? "opacity-100" : "opacity-0"}`} />
                    <span className="min-w-0 flex-1 truncate">{option.name}</span>
                    <span className="ml-2 shrink-0 text-xs text-muted-foreground">{option.base_unit ?? option.parent_group ?? option.gstin ?? ""}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selectedName && (
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Clear Tally master mapping" onClick={() => onSelect(null)}>
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}