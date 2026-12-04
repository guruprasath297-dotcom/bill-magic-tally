import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { IndianRupee, CalendarDays, ReceiptText, Clock, Truck, Package, ScanLine } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/empty-state";
import { formatINR, useMembership } from "@/lib/company";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: `Dashboard — ${APP_NAME}` },
      { name: "description", content: "Today's purchases, pending bills, suppliers and products at a glance." },
      { property: "og:title", content: `Dashboard — ${APP_NAME}` },
      { property: "og:description", content: "Today's purchases, pending bills, suppliers and products at a glance." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

const iso = (d: Date) => d.toISOString().slice(0, 10);

function Dashboard() {
  const { data: m } = useMembership();
  const { data } = useQuery({
    queryKey: ["dashboard-stats", m?.company?.id],
    enabled: !!m?.company,
    queryFn: async () => {
      const now = new Date();
      const today = iso(now);
      const monthStart = iso(new Date(now.getFullYear(), now.getMonth(), 1));
      const [todayRows, monthRows, pending, suppliers, products] = await Promise.all([
        supabase.from("purchase_invoices").select("grand_total").eq("invoice_date", today),
        supabase.from("purchase_invoices").select("grand_total").gte("invoice_date", monthStart),
        supabase.from("purchase_invoices").select("id", { count: "exact", head: true }).in("status", ["DRAFT", "PENDING_REVIEW"]),
        supabase.from("suppliers").select("id", { count: "exact", head: true }).eq("active", true),
        supabase.from("products").select("id", { count: "exact", head: true }).eq("active", true),
      ]);
      const sum = (r: { grand_total: number }[] | null) => (r ?? []).reduce((a, b) => a + Number(b.grand_total), 0);
      return {
        today: sum(todayRows.data),
        month: sum(monthRows.data),
        billsToday: todayRows.data?.length ?? 0,
        pending: pending.count ?? 0,
        suppliers: suppliers.count ?? 0,
        products: products.count ?? 0,
      };
    },
  });
  const s = data ?? { today: 0, month: 0, billsToday: 0, pending: 0, suppliers: 0, products: 0 };

  const cards = [
    { label: "Today's Purchase", value: formatINR(s.today), icon: IndianRupee },
    { label: "This Month's Purchase", value: formatINR(s.month), icon: CalendarDays },
    { label: "Bills Today", value: s.billsToday, icon: ReceiptText },
    { label: "Pending Bills", value: s.pending, icon: Clock },
    { label: "Suppliers", value: s.suppliers, icon: Truck },
    { label: "Products", value: s.products, icon: Package },
  ];

  return (
    <div>
      <PageHeader
        title={`Good day${m?.fullName ? `, ${m.fullName.split(" ")[0]}` : ""}`}
        description={m?.company?.name}
        action={<Button asChild size="lg"><Link to="/scan"><ScanLine className="h-4 w-4" /> Scan New Bill</Link></Button>}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-lg border bg-card p-5">
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              {label}
              <Icon className="h-4 w-4 text-primary" />
            </div>
            <div className="mt-3 font-display text-3xl font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
