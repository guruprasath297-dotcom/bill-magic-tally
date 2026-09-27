export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const UNITS = ["PCS", "BOX", "KG", "GRAM", "LTR", "ML", "PACK", "DOZEN", "CASE"] as const;
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28] as const;

export function friendlyDbError(e: { code?: string; message: string } | null, duplicateMsg: string) {
  if (!e) return null;
  if (e.code === "23505") return duplicateMsg;
  return e.message;
}

export const blankToNull = (v: string) => (v.trim() === "" ? null : v.trim());
