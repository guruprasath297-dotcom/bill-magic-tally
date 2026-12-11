export const TALLY_STATUSES = ["NOT_SENT", "READY", "SYNCING", "SYNCED", "FAILED", "WAITING_FOR_MASTER_RESOLUTION"] as const;

export const TALLY_LABEL: Record<string, string> = {
  NOT_SENT: "Not Sent",
  READY: "Waiting for Tally",
  SYNCING: "Syncing",
  SYNCED: "Synced",
  FAILED: "Failed",
  WAITING_FOR_MASTER_RESOLUTION: "Needs master resolution",
};

export const tallyLabel = (s: string) => TALLY_LABEL[s] ?? s;
