import { similarity } from "@/lib/invoice-checks";
import { normalizeTallyMasterKey } from "./master-actions";

export type TallyMasterOption = { name: string };
export type TallyMasterSuggestion<T extends TallyMasterOption> = { master: T; score: number };

const FUZZY_THRESHOLD = 0.4;

export function rankTallyMasterMatches<T extends TallyMasterOption>(rawName: string | null | undefined, masters: T[], limit = 5) {
  const search = rawName?.trim() ?? "";
  if (!search) return { exact: null as T | null, suggestions: [] as TallyMasterSuggestion<T>[] };

  const normalized = normalizeTallyMasterKey(search);
  const exact = masters.find((master) => normalizeTallyMasterKey(master.name) === normalized) ?? null;
  if (exact) return { exact, suggestions: [] as TallyMasterSuggestion<T>[] };

  const suggestions = masters
    .map((master) => ({ master, score: similarity(search, master.name) }))
    .filter((match) => match.score >= FUZZY_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.master.name.localeCompare(b.master.name))
    .slice(0, Math.max(0, limit));

  return { exact: null as T | null, suggestions };
}