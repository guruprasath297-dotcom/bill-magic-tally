import { createFileRoute } from "@tanstack/react-router";
import { handleBridgeConfig } from "@/lib/tally/bridge.server";

export const Route = createFileRoute("/api/public/tally-bridge/config")({
  server: { handlers: { GET: ({ request }) => handleBridgeConfig(request) } },
});