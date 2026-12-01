import type { TallyImportResult } from "./types";

const num = (value: unknown) => Number.parseInt(String(value ?? "0"), 10) || 0;
const normalizeKey = (key: string) => key.toLowerCase().replace(/[_-]/g, "");
const pick = (value: unknown, names: string[]) => {
  if (!value || typeof value !== "object") return undefined;
  const wanted = new Set(names.map(normalizeKey));
  const entry = Object.entries(value).find(([key]) => wanted.has(normalizeKey(key)));
  return entry?.[1];
};
const list = (value: unknown) => (Array.isArray(value) ? value : value == null || value === "" ? [] : [value])
  .map((item) => String(item).trim()).filter(Boolean);

/** Parses a Tally import response (XML or JSON). Success requires created/altered > 0 and no errors. */
export function parseImportResponse(body: string): TallyImportResult {
  const t = body.replace(/^\uFEFF/, "").trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(t);
      const bodyData = pick(pick(parsed, ["body"]), ["data"]);
      const data = bodyData ?? pick(parsed, ["data"]) ?? parsed;
      const lineErrors = list(pick(data, ["lineerror", "lineerrors"]));
      const errorValue = pick(data, ["errors", "error"]);
      const numericErrorCount = typeof errorValue === "number" || (typeof errorValue === "string" && /^\d+$/.test(errorValue.trim()));
      const errors = [...lineErrors, ...(numericErrorCount ? [] : list(errorValue))];
      const created = num(pick(data, ["created"]));
      const altered = num(pick(data, ["altered"]));
      const voucher = pick(data, ["lastvchid", "lastvch_id", "lastvchno", "vouchernumber"]);
      const errorCount = num(numericErrorCount ? errorValue : pick(data, ["errorcount", "error_count"]));
      if (errorCount > 0 && errors.length === 0) errors.push("Tally reported an import error.");
      return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: voucher ? String(voucher) : null };
    } catch {
      return { ok: false, created: 0, altered: 0, errors: ["TallyPrime returned malformed JSON; voucher creation was not confirmed."], voucherNumber: null };
    }
  }
  const tag = (n: string) => t.match(new RegExp(`<${n}(?:\\s[^>]*)?>([^<]*)</${n}>`, "i"))?.[1];
  const errors = [...t.matchAll(/<LINEERROR(?:\s[^>]*)?>([^<]*)<\/LINEERROR>/gi)].map((m) => m[1]?.trim() ?? "").filter(Boolean);
  const created = num(tag("CREATED"));
  const altered = num(tag("ALTERED"));
  if (num(tag("ERRORS")) > 0 && errors.length === 0) errors.push("Tally reported an error while importing.");
  return { ok: errors.length === 0 && created + altered > 0, created, altered, errors, voucherNumber: tag("LASTVCHID") ?? tag("LASTVCH_ID") ?? null };
}

export function verifyBridgeReportedResult(result: "SUCCESS" | "FAILED", tallyResponse: unknown) {
  const parsed = typeof tallyResponse === "string" ? parseImportResponse(tallyResponse) : null;
  const unconfirmedSuccess = result === "SUCCESS" && !parsed?.ok;
  return {
    finalResult: unconfirmedSuccess ? "FAILED" as const : result,
    parsed,
    errorMessage: unconfirmedSuccess
      ? parsed?.errors.join(" ") || "TallyPrime did not confirm that it created or changed the purchase."
      : null,
  };
}
