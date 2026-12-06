// Types shared by the service worker, the popup and the options page.

export type Phase = "unpaired" | "pairing" | "connecting" | "online" | "offline" | "revoked";

export interface Status {
  phase: Phase;
  paused: boolean;
  deviceId: string | null;
  deviceName: string;
  /** Site origin the browser is (or will be) paired with. */
  server: string;
  appUrl: string | null;
  pairing: { code: string; url: string; expiresAt: number } | null;
  /** Instance presence (`running`, `sleeping`, `waking`, …) as last reported by the edge. */
  instance: string | null;
  registered: boolean;
  /** Set while a tool call runs. */
  activity: { tool: string; tabTitle: string | null } | null;
  error: string | null;
  connectedSince: number | null;
  /** Why the last connection attempt failed, in a few kinds the popup can phrase (never a raw error string). */
  reason: "network" | "server" | "clock" | null;
  /** The popup's "Test connection": the last result. */
  lastTest: { ok: boolean; at: number } | null;
  /** The account this browser was approved by, its email masked by the server ("a•••@d.com"). Absent before newer servers. */
  account?: string | null;
}

export type Request =
  | { type: "status" }
  | { type: "connect" }
  | { type: "cancelPairing" }
  | { type: "disconnect" }
  | { type: "setPaused"; paused: boolean }
  | { type: "settingsChanged" }
  | { type: "reconnect" }
  | { type: "testConnection" };

export const STATUS_KEY = "status";
export const SETTINGS_KEY = "settings";
