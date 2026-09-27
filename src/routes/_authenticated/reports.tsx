import { createFileRoute } from "@tanstack/react-router";
import { BarChart3 } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({
    meta: [
      { title: `Reports — ${APP_NAME}` },
      { name: "description", content: "Purchase, supplier and GST reports." },
      { property: "og:title", content: `Reports — ${APP_NAME}` },
      { property: "og:description", content: "Purchase, supplier and GST reports." },
    ],
  }),
  component: () => (
    <div>
      <PageHeader title="Reports" description="Purchase, supplier and GST summaries." />
      <EmptyState icon={BarChart3} title="No reports yet" description="Reports will appear here once you have saved purchases." />
    </div>
  ),
});
