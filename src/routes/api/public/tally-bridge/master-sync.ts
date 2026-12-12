import { createFileRoute } from "@tanstack/react-router";
import { handleMasterSyncClaim, handleMasterSyncEvent } from "@/lib/tally/master-sync.server";

export const Route = createFileRoute("/api/public/tally-bridge/master-sync")({
  server: { handlers: {
    GET: ({ request }) => handleMasterSyncClaim(request),
    POST: ({ request }) => handleMasterSyncEvent(request),
  } },
});