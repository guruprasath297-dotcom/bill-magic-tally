import { supabase } from "@/integrations/supabase/client";
import {
  getTallyMasterSearchTerms,
  keepActiveMastersForCompany,
  TALLY_MASTER_PAGE_SIZE,
  type TallyMasterSearchPage,
  type TallyMasterType,
} from "./master-search";

export type TallyMasterPickerOption = {
  name: string;
  base_unit?: string | null;
  parent_group?: string | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  gstin?: string | null;
};

export async function fetchTallyMasterPage(
  companyId: string,
  masterType: TallyMasterType,
  search: string,
  page: number,
  parentGroup?: string,
): Promise<TallyMasterSearchPage<TallyMasterPickerOption>> {
  const from = page * TALLY_MASTER_PAGE_SIZE;
  const to = from + TALLY_MASTER_PAGE_SIZE - 1;
  const terms = getTallyMasterSearchTerms(search);

  try {
    if (masterType === "STOCK_ITEM") {
      let request = supabase.from("tally_stock_items")
        .select("company_id, name, base_unit, parent_group, hsn_code, gst_rate, is_active", { count: "exact" })
        .eq("company_id", companyId)
        .eq("is_active", true);
      for (const term of terms) request = request.ilike("name", `%${term}%`);
      const { data, error, count } = await request.order("name").range(from, to);
      if (error) throw error;
      const options = keepActiveMastersForCompany(data ?? [], companyId).map((row) => ({
        name: row.name,
        base_unit: row.base_unit,
        parent_group: row.parent_group,
        hsn_code: row.hsn_code,
        gst_rate: row.gst_rate == null ? null : Number(row.gst_rate),
      }));
      return { options, count: count ?? options.length, page };
    }

    let request = supabase.from("tally_ledgers")
      .select("company_id, name, parent_group, gstin, is_active", { count: "exact" })
      .eq("company_id", companyId)
      .eq("is_active", true);
    if (parentGroup) request = request.ilike("parent_group", parentGroup);
    for (const term of terms) request = request.ilike("name", `%${term}%`);
    const { data, error, count } = await request.order("name").range(from, to);
    if (error) throw error;
    const options = keepActiveMastersForCompany(data ?? [], companyId).map((row) => ({
      name: row.name,
      parent_group: row.parent_group,
      gstin: row.gstin,
    }));
    return { options, count: count ?? options.length, page };
  } catch (error) {
    console.error("Could not load synchronized Tally master options", { companyId, masterType, error });
    throw error;
  }
}