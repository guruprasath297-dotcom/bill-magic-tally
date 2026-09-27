import { createFileRoute } from "@tanstack/react-router";
import { ScanLine } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/scan")({
  head: () => ({
    meta: [
      { title: `Scan Purchase — ${APP_NAME}` },
      { name: "description", content: "Upload a purchase bill to turn it into an entry." },
      { property: "og:title", content: `Scan Purchase — ${APP_NAME}` },
      { property: "og:description", content: "Upload a purchase bill to turn it into an entry." },
    ],
  }),
  component: () => (
    <div>
      <PageHeader title="Scan Purchase" description="Upload a bill photo or PDF to create a purchase entry." />
      <EmptyState icon={ScanLine} title="Bill scanning is coming in Phase 2" description="Once enabled, you'll upload a bill here, review the details it reads, and save it as a purchase." />
    </div>
  ),
});
