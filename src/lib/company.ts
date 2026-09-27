import { queryOptions, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type Membership = {
  userId: string;
  email: string | null;
  fullName: string | null;
  company: {
    id: string;
    name: string;
    business_name: string | null;
    gstin: string | null;
    address: string | null;
    state: string | null;
    state_code: string | null;
    financial_year: string | null;
  } | null;
  roles: string[];
};

export const membershipQuery = queryOptions({
  queryKey: ["membership"],
  queryFn: async (): Promise<Membership> => {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) throw new Error("Not signed in");
    const user = userData.user;
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("full_name, email, company_id, companies(id, name, business_name, gstin, address, state, state_code, financial_year)")
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw error;
    const company = (profile?.companies as Membership["company"]) ?? null;
    let roles: string[] = [];
    if (company) {
      const { data: r } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .eq("company_id", company.id);
      roles = (r ?? []).map((x) => x.role);
    }
    return {
      userId: user.id,
      email: user.email ?? null,
      fullName: profile?.full_name ?? (user.user_metadata?.["full_name"] as string | undefined) ?? null,
      company,
      roles,
    };
  },
});

export function useMembership() {
  return useQuery(membershipQuery);
}

export const formatINR = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n);
