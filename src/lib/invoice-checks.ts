// Pure helpers shared by server processing and the verification screen.

export const LOW_CONFIDENCE = 85;
export const TOLERANCE = 1; // rupees

const r2 = (n: number) => Math.round(n * 100) / 100;

export type ItemLike = {
  quantity: number | null; rate: number | null; discount_percent: number | null; discount_amount: number | null;
  gst_percent: number | null; cgst_amount: number | null; sgst_amount: number | null; igst_amount: number | null;
  cess_amount: number | null; taxable_amount: number | null; total_amount: number | null;
};

export type CalcIssue = { scope: string; message: string };

export function calculate(items: ItemLike[], printed: { discount: number | null; taxable_amount: number | null; cgst: number | null; sgst: number | null; igst: number | null; cess: number | null; round_off: number | null; grand_total: number | null }) {
  const issues: CalcIssue[] = [];
  let gross = 0, disc = 0, taxable = 0, tax = 0, cess = 0;
  items.forEach((it, i) => {
    const q = it.quantity ?? 0, rate = it.rate ?? 0;
    const g = q * rate;
    const d = it.discount_amount ?? (it.discount_percent ? (g * it.discount_percent) / 100 : 0);
    const t = g - d;
    const gstAmt = (it.cgst_amount ?? 0) + (it.sgst_amount ?? 0) + (it.igst_amount ?? 0);
    const expectedGst = it.gst_percent != null ? (t * it.gst_percent) / 100 : gstAmt;
    gross += g; disc += d; taxable += t; tax += gstAmt || expectedGst; cess += it.cess_amount ?? 0;
    const line = `Line ${i + 1}`;
    if (it.taxable_amount != null && Math.abs(it.taxable_amount - t) > TOLERANCE)
      issues.push({ scope: line, message: `Quantity × rate − discount = ${r2(t)}, bill shows ${it.taxable_amount}.` });
    if (gstAmt && it.gst_percent != null && Math.abs(gstAmt - expectedGst) > TOLERANCE)
      issues.push({ scope: line, message: `GST ${it.gst_percent}% should be ${r2(expectedGst)}, bill shows ${r2(gstAmt)}.` });
  });
  const calcTotal = taxable + tax + cess + (printed.round_off ?? 0);
  const result = { gross: r2(gross), discount: r2(disc), taxable: r2(taxable), gst: r2(tax), cess: r2(cess), grand_total: r2(calcTotal) };
  const printedGst = (printed.cgst ?? 0) + (printed.sgst ?? 0) + (printed.igst ?? 0);
  if (printed.taxable_amount != null && Math.abs(printed.taxable_amount - result.taxable) > TOLERANCE)
    issues.push({ scope: "Totals", message: `Calculated taxable amount ${result.taxable}, bill shows ${printed.taxable_amount}.` });
  if (printedGst && Math.abs(printedGst - result.gst) > TOLERANCE)
    issues.push({ scope: "Totals", message: `Calculated GST ${result.gst}, bill shows ${r2(printedGst)}.` });
  const totalMismatch = printed.grand_total == null || Math.abs(printed.grand_total - result.grand_total) > TOLERANCE;
  return { calculated: result, issues, totalMismatch };
}

export const normalizeName = (s: string) =>
  s.toUpperCase().replace(/\b(M\/S|MS|PVT|PRIVATE|LTD|LIMITED|LLP|CO|COMPANY|THE|AND|&)\b/g, " ").replace(/[^A-Z0-9]+/g, " ").trim().replace(/\s+/g, " ");

function trigrams(s: string) {
  const t = `  ${s} `; const set = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}
export function similarity(a: string, b: string) {
  const A = trigrams(normalizeName(a)), B = trigrams(normalizeName(b));
  if (!A.size || !B.size) return 0;
  let inter = 0; A.forEach((x) => { if (B.has(x)) inter++; });
  return (2 * inter) / (A.size + B.size);
}
