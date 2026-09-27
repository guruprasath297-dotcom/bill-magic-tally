import { createFileRoute } from "@tanstack/react-router";
import { handleFetchJobs } from "@/lib/tally/bridge.server";

export const Route = createFileRoute("/api/public/tally-bridge/jobs")({
  server: { handlers: { GET: ({ request }) => handleFetchJobs(request) } },
});
