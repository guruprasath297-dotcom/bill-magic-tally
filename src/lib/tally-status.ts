export const TALLY_STATUSES = ["NOT_SENT", "READY", "SYNCING", "SYNCED", "FAILED"] as const;

export const TALLY_LABEL: Record<string, string> = {
  NOT_SENT: "Not Sent",
  READY: "Waiting for Tally",
  SYNCING: "Syncing",
  SYNCED: "Synced",
  FAILED: "Failed",
};

export const tallyLabel = (s: string) => TALLY_LABEL[s] ?? s;
