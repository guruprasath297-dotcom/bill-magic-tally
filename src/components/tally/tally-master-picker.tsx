import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fetchTallyMasterPage, type TallyMasterPickerOption } from "@/lib/tally/master-options";
import { getNextTallyMasterPage, getTallyMasterMatches, type TallyMasterType } from "@/lib/tally/master-search";

export type { TallyMasterPickerOption } from "@/lib/tally/master-options";

export function TallyMasterPicker({
  companyId,
  masterType,
  selectedCompanyName,
  hasSelectedCompanySnapshot,
  options,
  selectedName,
  parentGroup,
  placeholder,
  searchPlaceholder,
  onSelect,
}: {
  companyId: string;
  masterType: TallyMasterType;
  selectedCompanyName: string | null;
  hasSelectedCompanySnapshot: boolean;
  options: TallyMasterPickerOption[];
  selectedName: string | null;
  parentGroup?: string;
  placeholder: string;
  searchPlaceholder: string;
  onSelect: (name: string | null, option?: TallyMasterPickerOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedDetails, setSelectedDetails] = useState<TallyMasterPickerOption | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useInfiniteQuery({
    queryKey: ["tally-master-picker", companyId, masterType, parentGroup ?? null, selectedCompanyName, debouncedSearch],
    enabled: open && hasSelectedCompanySnapshot,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchTallyMasterPage(companyId, masterType, debouncedSearch, pageParam, parentGroup),
    getNextPageParam: (lastPage, pages) => getNextTallyMasterPage(lastPage, pages),
  });
  const pages = query.data?.pages ?? [];
  const remoteOptions = useMemo(() => pages.flatMap((page) => page.options), [pages]);
  const localSuggestions = hasSelectedCompanySnapshot
    ? parentGroup ? options.filter((option) => option.parent_group?.trim().toLocaleLowerCase() === parentGroup.toLocaleLowerCase()) : options
    : [];
  const filtered = useMemo(
    () => getTallyMasterMatches(debouncedSearch, localSuggestions, remoteOptions),
    [debouncedSearch, localSuggestions, remoteOptions],
  );
  const lastPage = pages[pages.length - 1];
  const searching = search.trim() !== debouncedSearch;
  const selectedOption = selectedDetails?.name === selectedName
    ? selectedDetails
    : options.find((option) => option.name === selectedName) ?? remoteOptions.find((option) => option.name === selectedName) ?? null;
  const selectedMetadata = selectedOption ? getMasterDetails(selectedOption, masterType) : null;
  const masterLabel = masterType === "STOCK_ITEM" ? "Stock Items" : parentGroup ? `${parentGroup} Ledgers` : "Ledgers";

  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1">
        <Popover open={open} onOpenChange={(value) => { setOpen(value); if (!value) setSearch(""); }}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="h-8 w-full min-w-0 justify-between px-2 text-xs">
              <span className="truncate">{selectedName ?? placeholder}</span>
              <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput value={search} onValueChange={setSearch} placeholder={searchPlaceholder} />
              <CommandList>
                {!searching && query.isLoading && <CommandEmpty>Loading Tally masters…</CommandEmpty>}
                {searching && <CommandEmpty>Searching Tally masters…</CommandEmpty>}
                {!searching && query.error && (
                  <CommandEmpty>
                    <div className="space-y-2 px-2">
                      <p>Tally masters couldn’t be loaded. Please try again.</p>
                      <Button type="button" size="sm" variant="outline" onClick={() => { void query.refetch(); }}>Retry</Button>
                    </div>
                  </CommandEmpty>
                )}
                {!searching && !query.isLoading && !query.error && !filtered.length && (
                  <CommandEmpty>
                    <div className="space-y-2 px-2">
                      {!selectedCompanyName
                        ? <p>No Tally company is selected. Open Tally Data to connect and choose one.</p>
                        : !hasSelectedCompanySnapshot
                          ? <p>No verified Tally master snapshot is saved for {selectedCompanyName} yet.</p>
                          : lastPage?.count === 0 && !debouncedSearch
                            ? <p>No synchronized {masterLabel} are saved for {selectedCompanyName}.</p>
                            : <p>No matching Tally master found. Try fewer words or another search.</p>}
                      <Button asChild type="button" size="sm" variant="outline">
                        <Link to="/tally" onClick={() => setOpen(false)}>Open Tally Data</Link>
                      </Button>
                    </div>
                  </CommandEmpty>
                )}
                {!searching && filtered.length > 0 && (
                  <CommandGroup>
                    {filtered.map((option) => (
                      <CommandItem key={option.name} value={option.name} onSelect={() => { onSelect(option.name, option); setSelectedDetails(option); setOpen(false); setSearch(""); }}>
                        <Check className={`mr-2 h-4 w-4 ${selectedName === option.name ? "opacity-100" : "opacity-0"}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{option.name}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">{getMasterDetails(option, masterType) ?? "No extra details"}</span>
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
                {!searching && debouncedSearch && remoteOptions.length === 0 && filtered.length > 0 && (
                  <p className="px-3 py-2 text-xs text-muted-foreground">Similar names are suggestions only; confirm the exact Tally name.</p>
                )}
                {!searching && query.hasNextPage && filtered.length > 0 && (
                  <button
                    type="button"
                    className="w-full px-3 py-2 text-left text-xs font-medium text-primary disabled:opacity-50"
                    disabled={query.isFetchingNextPage}
                    onClick={() => { void query.fetchNextPage(); }}
                  >
                    {query.isFetchingNextPage ? "Loading more…" : `Show more matches (${remoteOptions.length} of ${lastPage?.count ?? 0})`}
                  </button>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {selectedMetadata && <p className="mt-1 truncate text-[11px] text-muted-foreground">{selectedMetadata}</p>}
      </div>
      {selectedName && (
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Clear Tally master mapping" onClick={() => { onSelect(null); setSelectedDetails(null); }}>
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}

function getMasterDetails(option: TallyMasterPickerOption, masterType: TallyMasterType) {
  const values = masterType === "STOCK_ITEM"
    ? [
        option.base_unit ? `Unit ${option.base_unit}` : null,
        option.hsn_code ? `HSN ${option.hsn_code}` : null,
        option.gst_rate == null ? null : `GST ${option.gst_rate}%`,
      ]
    : [option.parent_group ? `Group ${option.parent_group}` : null, option.gstin ? `GSTIN ${option.gstin}` : null];
  return values.filter((value): value is string => !!value).join(" · ") || null;
}