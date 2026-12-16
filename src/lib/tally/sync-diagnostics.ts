import { parseImportResponse } from "./responseParser";

export const TALLY_SYNC_DIAGNOSTIC_STATUSES = [
  "BRIDGE_CONNECTION_FAILED",
  "TALLY_COMPANY_NOT_FOUND",
  "XML_IMPORT_FAILED",
  "SUPPLIER_LEDGER_ERROR",
  "STOCK_ITEM_ERROR",
  "UNIT_ERROR",
  "VOUCHER_CREATED",
  "VERIFICATION_REQUIRED",
] as const;

export type TallySyncDiagnosticStatus = (typeof TALLY_SYNC_DIAGNOSTIC_STATUSES)[number];

export const TALLY_SYNC_DIAGNOSTIC_LABELS: Record<TallySyncDiagnosticStatus, string> = {
  BRIDGE_CONNECTION_FAILED: "Bridge Connection Failed",
  TALLY_COMPANY_NOT_FOUND: "Tally Company Not Found",
  XML_IMPORT_FAILED: "XML Import Failed",
  SUPPLIER_LEDGER_ERROR: "Supplier Ledger Error",
  STOCK_ITEM_ERROR: "Stock Item Error",
  UNIT_ERROR: "Unit Error",
  VOUCHER_CREATED: "Voucher Created",
  VERIFICATION_REQUIRED: "Verification Required",
};

type TallyDiagnosticInput = {
  result: string;
  rawResponse: string | null;
  httpStatus: number | null;
  connectionStatus: "CONNECTED" | "FAILED" | "UNKNOWN";
  failureReason: string | null;
  responseTruncated: boolean;
  supplierLedgerName?: string | null;
};

export type TallyImportDetails = {
  status: string | null;
  created: number;
  altered: number;
  deleted: number | null;
  errors: number;
  cancelled: number;
  exceptions: number;
  last_vchid: string | null;
  line_errors: string[];
};

function normalizedField(value: string) {
  return value.toLowerCase().replace(/[_-]/g, "");
}

function countField(raw: string, field: string): number | null {
  const xmlValue = raw.match(new RegExp(`<${field}(?:\\s[^>]*)?>([\\s\\S]*?)</${field}\\s*>`, "i"))?.[1]?.trim();
  if (xmlValue !== undefined) {
    const parsed = Number.parseInt(xmlValue, 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
  }

  if (!raw.trimStart().startsWith("{") && !raw.trimStart().startsWith("[")) return null;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) return null;
    const root = decoded as Record<string, unknown>;
    const body = root["body"];
    const bodyRecord = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
    const data = bodyRecord?.["data"];
    const dataRecord = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
    const direct = root["data"];
    const directRecord = direct && typeof direct === "object" && !Array.isArray(direct) ? direct as Record<string, unknown> : null;
    const record = dataRecord ?? directRecord ?? root;
    const entry = Object.entries(record).find(([key]) => normalizedField(key) === normalizedField(field));
    const parsed = Number.parseInt(String(entry?.[1] ?? ""), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
  } catch {
    return null;
  }
}

export function readTallyImportDetails(rawResponse: string | null): TallyImportDetails | null {
  if (rawResponse == null) return null;
  const parsed = parseImportResponse(rawResponse);
  return {
    status: parsed.status,
    created: parsed.created,
    altered: parsed.altered,
    deleted: countField(rawResponse, "DELETED"),
    errors: parsed.errorCount,
    cancelled: parsed.cancelled,
    exceptions: parsed.exceptions,
    last_vchid: parsed.voucherNumber,
    line_errors: parsed.lineErrors,
  };
}

export function classifyTallySyncDiagnostic(input: TallyDiagnosticInput): TallySyncDiagnosticStatus {
  const parsed = input.rawResponse == null ? null : parseImportResponse(input.rawResponse);
  if (input.result === "SUCCESS" && parsed?.ok) return "VOUCHER_CREATED";
  if (input.responseTruncated) return "VERIFICATION_REQUIRED";

  if (input.httpStatus == null && input.connectionStatus === "FAILED") return "BRIDGE_CONNECTION_FAILED";
  if (input.httpStatus == null && input.rawResponse == null && /connection|timeout|refused|network|fetch failed/i.test(input.failureReason ?? "")) {
    return "BRIDGE_CONNECTION_FAILED";
  }

  const responseErrors = parsed?.lineErrors.join(" ") ?? "";
  const failureText = `${responseErrors} ${input.failureReason ?? ""}`.toLocaleLowerCase();
  if (/company.{0,80}(not found|does not exist|not selected|not active)|(?:not found|does not exist|not selected).{0,80}company/i.test(failureText)) {
    return "TALLY_COMPANY_NOT_FOUND";
  }
  if (/\bunit\b.{0,80}(not found|does not exist|invalid|unknown|missing)|(?:not found|does not exist|invalid|unknown|missing).{0,80}\bunit\b/i.test(failureText)) {
    return "UNIT_ERROR";
  }
  if (/stock\s*item/i.test(failureText)) return "STOCK_ITEM_ERROR";

  const supplierName = input.supplierLedgerName?.trim().toLocaleLowerCase();
  if (/supplier|party\s+ledger|sundry\s+creditor/i.test(failureText) || (supplierName && failureText.includes(supplierName))) {
    return "SUPPLIER_LEDGER_ERROR";
  }

  if (parsed && parsed.exceptions > 0 && parsed.lineErrors.length === 0) return "VERIFICATION_REQUIRED";
  if (input.httpStatus != null && input.httpStatus >= 400) return "XML_IMPORT_FAILED";
  if (parsed && (parsed.errorCount > 0 || parsed.cancelled > 0 || (parsed.status != null && parsed.status !== "1") || parsed.lineErrors.length > 0)) {
    return "XML_IMPORT_FAILED";
  }
  return "VERIFICATION_REQUIRED";
}