import type { TallyMode, TallyPurchaseInput } from "./types";
import { buildPurchaseVoucher } from "./voucherBuilder";
import { toTallyJson } from "./json";
import { toTallyJsonEx } from "./jsonex";
import { toTallyXml } from "./xml";
import { validatePurchaseInput, validateVoucher } from "./validators";

export * from "./types";
export { TallyClient, isBridgeOnline } from "./client";
export { idempotencyKey } from "./voucherBuilder";

/** Purchase -> voucher -> wire payload for the chosen mode. */
export function preparePurchasePayload(p: TallyPurchaseInput, mode: TallyMode, tallyCompany: string | null, ledgerMappings: Record<string, string> = {}) {
  const inputErrors = validatePurchaseInput(p);
  if (inputErrors.length) return { ok: false as const, errors: inputErrors };
  const voucher = buildPurchaseVoucher(p, ledgerMappings);
  const errors = validateVoucher(voucher);
  if (errors.length) return { ok: false as const, errors };
  const payload = mode === "XML" ? toTallyXml(voucher, tallyCompany)
    : JSON.stringify(mode === "JSONEX" ? toTallyJsonEx(voucher, tallyCompany) : toTallyJson(voucher, tallyCompany), null, 2);
  return { ok: true as const, voucher, payload };
}
