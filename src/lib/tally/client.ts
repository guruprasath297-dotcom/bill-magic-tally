import { TallyBridgeUnavailable, type TallyImportResult, type TallyMode } from "./types";
import { parseImportResponse } from "./responseParser";

/** A bridge is considered online if it checked in within this window. */
export const BRIDGE_ONLINE_MS = 2 * 60 * 1000;

export type TallySettingsRow = {
  connection_mode: string;
  port: number;
  tally_version: string | null;
  tally_company_name: string | null;
  bridge_last_seen_at: string | null;
};

export const isBridgeOnline = (s: Pick<TallySettingsRow, "bridge_last_seen_at"> | null) =>
  !!s?.bridge_last_seen_at && Date.now() - new Date(s.bridge_last_seen_at).getTime() < BRIDGE_ONLINE_MS;

/**
 * Talks to TallyPrime through the Windows Tally Bridge. The bridge (a later phase)
 * runs on the Tally PC, pulls work and forwards it to localhost:<port>.
 * Until it exists, every call fails honestly.
 */
export class TallyClient {
  constructor(private settings: TallySettingsRow | null) {}

  get mode(): TallyMode {
    return (this.settings?.connection_mode as TallyMode) ?? "JSON";
  }

  async testConnection(): Promise<{ ok: true; version: string | null; company: string | null }> {
    if (!isBridgeOnline(this.settings)) throw new TallyBridgeUnavailable();
    // Bridge transport lands in the next phase; never report success without it.
    throw new TallyBridgeUnavailable();
  }

  async importVoucher(_payload: string): Promise<TallyImportResult> {
    if (!isBridgeOnline(this.settings)) throw new TallyBridgeUnavailable();
    throw new TallyBridgeUnavailable();
  }

  static parse = parseImportResponse;
}
