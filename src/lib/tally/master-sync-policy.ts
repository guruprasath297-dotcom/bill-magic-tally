export function createManualMasterSyncPlan() {
  return { syncMode: "FULL" as const, sinceAlterId: 0 };
}