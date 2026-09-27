import { createFileRoute } from "@tanstack/react-router";
import { handleJobResult } from "@/lib/tally/bridge.server";

export const Route = createFileRoute("/api/public/tally-bridge/result")({
  server: { handlers: { POST: ({ request }) => handleJobResult(request) } },
});
