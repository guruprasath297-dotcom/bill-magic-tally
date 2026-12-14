import { rankTallyMasterMatches, type TallyMasterOption } from "./master-matching";

export const TALLY_MASTER_PAGE_SIZE = 100;

export type TallyMasterType = "STOCK_ITEM" | "LEDGER";

export type TallyMasterSearchPage<T> = {
  options: T[];
  count: number;
  page: number;
};

export function isCurrentTallyMasterSnapshot(selectedCompany: string | null, syncedCompany: string | null) {
  return !!selectedCompany?.trim() && selectedCompany === syncedCompany;
}

export function keepActiveMastersForCompany<T extends { company_id: string; is_active: boolean }>(
  rows: readonly T[],
  companyId: string,
) {
  return rows.filter((row) => row.company_id === companyId && row.is_active);
}

export function getTallyMasterSearchTerms(search: string) {
  return search
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => term.replace(/[\\%_]/g, "\\$&"));
}

export function getNextTallyMasterPage<T>(
  lastPage: TallyMasterSearchPage<T>,
  pages: readonly TallyMasterSearchPage<T>[],
): number | undefined {
  const loaded = pages.reduce((total, page) => total + page.options.length, 0);
  return lastPage.options.length === TALLY_MASTER_PAGE_SIZE && loaded < lastPage.count
    ? pages.length
    : undefined;
}

export function getTallyMasterMatches<T extends TallyMasterOption>(
  search: string,
  localSuggestions: readonly T[],
  remoteResults: readonly T[],
): T[] {
  if (!search.trim()) return [...remoteResults];
  if (remoteResults.length) return [...remoteResults];
  return rankTallyMasterMatches(search, [...localSuggestions], 100).suggestions.map((match) => match.master);
}