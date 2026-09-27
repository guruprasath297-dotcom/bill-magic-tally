import { createFileRoute } from "@tanstack/react-router";
import { Link2 } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { APP_NAME } from "@/lib/app-config";

export const Route = createFileRoute("/_authenticated/tally")({
  head: () => ({
    meta: [
      { title: `Tally — ${APP_NAME}` },
      { name: "description", content: "Connection to TallyPrime for sending approved purchases." },
      { property: "og:title", content: `Tally — ${APP_NAME}` },
      { property: "og:description", content: "Connection to TallyPrime for sending approved purchases." },
    ],
  }),
  component: () => (
    <div>
      <PageHeader title="Tally" description="Send approved purchases to TallyPrime." />
      <EmptyState icon={Link2} title="Not connected yet" description="The TallyPrime connection will be set up in a later phase. Approved purchases will be sent from here." />
    </div>
  ),
});
