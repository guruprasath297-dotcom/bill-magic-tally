import { createFileRoute, redirect } from "@tanstack/react-router";
import { APP_NAME, APP_TAGLINE } from "@/lib/app-config";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: `${APP_NAME} — ${APP_TAGLINE}` },
      { name: "description", content: "Scan purchase bills, review them, and keep them ready for TallyPrime." },
      { property: "og:title", content: `${APP_NAME} — ${APP_TAGLINE}` },
      { property: "og:description", content: "Scan purchase bills, review them, and keep them ready for TallyPrime." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  beforeLoad: () => {
    throw redirect({ to: "/dashboard" });
  },
});
