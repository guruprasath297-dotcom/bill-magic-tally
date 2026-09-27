import { createFileRoute } from "@tanstack/react-router";
import { handleHeartbeat } from "@/lib/tally/bridge.server";

export const Route = createFileRoute("/api/public/tally-bridge/heartbeat")({
  server: { handlers: { POST: ({ request }) => handleHeartbeat(request) } },
});
