import { createFileRoute } from "@tanstack/react-router";
import { handleMasterActionClaim, handleMasterActionResult } from "@/lib/tally/bridge.server";

export const Route = createFileRoute("/api/public/tally-bridge/master-actions")({
  server: { handlers: {
    GET: ({ request }) => handleMasterActionClaim(request),
    POST: ({ request }) => handleMasterActionResult(request),
  } },
});