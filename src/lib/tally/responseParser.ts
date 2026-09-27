import type { TallyImportResult } from "./types";

const num = (s: string | undefined) => (s ? Number(s) || 0 : 0);

/** Parses a Tally import response (XML or JSON). Success requires created/altered > 0 and no errors. */
export function parseImportResponse(body: string): TallyImportResult {
  const t = body.trim();
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      const d = ((j["body"] as Record<string, unknown>)?.["data"] ?? j) as Record<string, unknown>;
      const errs = ([] as unknown[]).concat(d["lineerror"] ?? d["errors"] ?? []).map(String).filter(Boolean);
      const created = num(String(d["created"] ?? "0"));
      const altered = num(String(d["altered"] ?? "0"));
      const vch = d["lastvchid"] ?? d["vouchernumber"];
      return { ok: errs.length === 0 && created + altered > 0, created, altered, errors: errs, voucherNumber: vch ? String(vch) : null };
    } catch {
      return { ok: false, created: 0, altered: 0, errors: ["Tally sent a response that could not be read."], voucherNumber: null };
    }
  }
  const tag = (n: string) => t.match(new RegExp(`<${n}>([^<]*)</${n}>`, "i"))?.[1];
  const errors = [...t.matchAll(/<LINEERROR>([^<]*)<\/LINEERROR>/gi)].map((m) => m[1]!.trim()).filter(Boolean);
  const created = num(tag("CREATED"));
  const altered = num(tag("ALTERED"));
  if (num(tag("ERRORS")) > 0 && errors.length === 0) errors.push("Tally reported an error while importing.");
  return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: tag("LASTVCHID") ?? null };
}
