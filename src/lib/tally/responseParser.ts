import type { TallyImportResult, TallyImportSummary } from "./types";

const num = (value: unknown) => Number.parseInt(String(value ?? "0"), 10) || 0;
const normalizeKey = (key: string) => key.toLowerCase().replace(/[_-]/g, "");
const pick = (value: unknown, names: string[]) => {
  if (!value || typeof value !== "object") return undefined;
  const wanted = new Set(names.map(normalizeKey));
  const entry = Object.entries(value).find(([key]) => wanted.has(normalizeKey(key)));
  return entry?.[1];
};
const decodeXmlText = (value: string) => value
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/<[^>]+>/g, " ")
  .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"')
  .replace(/&apos;/gi, "'").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
const list = (value: unknown) => (Array.isArray(value) ? value : value == null || value === "" ? [] : [value])
  .map((item) => decodeXmlText(String(item))).filter(Boolean);

function normalizedVoucherNumber(value: unknown) {
  const text = String(value ?? "").trim();
  return !text || /^0+$/.test(text) ? null : text;
}

function makeResult(fields: {
  status: string | null;
  created: number;
  altered: number;
  errorCount: number;
  cancelled: number;
  exceptions: number;
  lineErrors: string[];
  messages: string[];
  voucherNumber: string | null;
}): TallyImportResult {
  const errors = [...fields.lineErrors, ...fields.messages];
  if (fields.status !== null && fields.status !== "1") errors.push(`TallyPrime returned STATUS=${fields.status}; import was not confirmed.`);
  if (fields.errorCount > 0 && fields.lineErrors.length === 0 && fields.messages.length === 0) {
    errors.push(`TallyPrime reported ERRORS=${fields.errorCount} without a LINEERROR explanation.`);
  }
  if (fields.cancelled > 0) errors.push(`TallyPrime reported CANCELLED=${fields.cancelled}.`);
  if (fields.exceptions > 0) {
    errors.push(`TallyPrime reported EXCEPTIONS=${fields.exceptions}${fields.lineErrors.length ? "." : " but returned no LINEERROR explanation."}`);
  }
  if (fields.created + fields.altered === 0 && errors.length === 0) errors.push("TallyPrime did not report a created or altered voucher.");
  const summary: TallyImportSummary = {
    status: fields.status?.slice(0, 40) ?? null,
    created: fields.created,
    altered: fields.altered,
    errors: fields.errorCount,
    cancelled: fields.cancelled,
    exceptions: fields.exceptions,
    line_errors: fields.lineErrors.slice(0, 200),
    voucher_number: fields.voucherNumber,
  };
  return {
    ok: (fields.status === null || fields.status === "1") && fields.created + fields.altered > 0 && errors.length === 0,
    status: fields.status,
    created: fields.created,
    altered: fields.altered,
    errorCount: fields.errorCount,
    cancelled: fields.cancelled,
    exceptions: fields.exceptions,
    lineErrors: fields.lineErrors,
    errors,
    voucherNumber: fields.voucherNumber,
    summary,
  };
}

/** Parses every Tally import counter; success needs create/alter evidence and no reported issues. */
export function parseImportResponse(body: string): TallyImportResult {
  const text = body.replace(/^\uFEFF/, "").trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      const bodyData = pick(pick(parsed, ["body"]), ["data"]);
      const data = bodyData ?? pick(parsed, ["data"]) ?? parsed;
      const lineErrors = list(pick(data, ["lineerror", "lineerrors"]) ?? pick(parsed, ["lineerror", "lineerrors"]));
      const errorValue = pick(data, ["errors", "error"]);
      const numericErrorCount = typeof errorValue === "number" || (typeof errorValue === "string" && /^\d+$/.test(errorValue.trim()));
      const status = pick(data, ["status"]) ?? pick(pick(parsed, ["header"]), ["status"]) ?? pick(parsed, ["status"]);
      return makeResult({
        status: status == null || String(status).trim() === "" ? null : String(status).trim(),
        created: num(pick(data, ["created"])),
        altered: num(pick(data, ["altered"])),
        errorCount: num(numericErrorCount ? errorValue : pick(data, ["errorcount", "error_count"])),
        cancelled: num(pick(data, ["cancelled", "canceled"])),
        exceptions: num(pick(data, ["exceptions"])),
        lineErrors,
        messages: numericErrorCount ? [] : list(errorValue),
        voucherNumber: normalizedVoucherNumber(pick(data, ["lastvchid", "lastvch_id", "lastvchno", "vouchernumber"])),
      });
    } catch {
      return makeResult({ status: null, created: 0, altered: 0, errorCount: 0, cancelled: 0, exceptions: 0,
        lineErrors: [], messages: ["TallyPrime returned malformed JSON; voucher creation was not confirmed."], voucherNumber: null });
    }
  }

  const tag = (name: string) => text.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`, "i"))?.[1];
  const lineErrors = [...text.matchAll(/<LINEERROR(?:\s[^>]*)?>([\s\S]*?)<\/LINEERROR\s*>/gi)].flatMap((match) => list(match[1]));
  return makeResult({
    status: tag("STATUS")?.trim() || null,
    created: num(tag("CREATED")),
    altered: num(tag("ALTERED")),
    errorCount: num(tag("ERRORS")),
    cancelled: num(tag("CANCELLED")),
    exceptions: num(tag("EXCEPTIONS")),
    lineErrors,
    messages: [],
    voucherNumber: normalizedVoucherNumber(tag("LASTVCHID") ?? tag("LASTVCH_ID") ?? tag("LASTVCHNO")),
  });
}

export function verifyBridgeReportedResult(result: "SUCCESS" | "FAILED", tallyResponse: unknown) {
  const parsed = typeof tallyResponse === "string" ? parseImportResponse(tallyResponse) : null;
  const unconfirmedSuccess = result === "SUCCESS" && !parsed?.ok;
  const finalResult = unconfirmedSuccess ? "FAILED" as const : result;
  return {
    finalResult,
    parsed,
    errorMessage: finalResult === "FAILED"
      ? parsed ? parsed.errors.join(" ") || "TallyPrime did not confirm that it created or changed the purchase."
        : unconfirmedSuccess ? "TallyPrime did not confirm that it created or changed the purchase." : null
      : null,
  };
}

export function getTallyRetryBlockReason(tallyResponse: unknown, confirmedNoVoucher: boolean) {
  const parsed = typeof tallyResponse === "string" ? parseImportResponse(tallyResponse) : null;
  if (parsed && (parsed.created > 0 || parsed.altered > 0)) {
    return `Tally reported CREATED=${parsed.created} and ALTERED=${parsed.altered}; automatic retry is blocked to prevent a duplicate. Resolve this voucher in TallyPrime first.`;
  }
  if (!confirmedNoVoucher) return "Check TallyPrime's Purchase Register and confirm no matching voucher exists before retrying.";
  return null;
}
