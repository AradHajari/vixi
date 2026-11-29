/**
 * What the Rust `computer_state` command returns: the node's `status` plus what only the OS can say. The default call is light
 * (no app scan, no CLI): `apps`, `folders` and `accessedToday` are filled only for `computer_state({ full: true })`.
 */
export interface ComputerState {
  reachable: boolean;
  paired: boolean;
  nodeId: string | null;
  name: string;
  accessibility: boolean;
  screenRecording: boolean;
  installed: boolean;
  approval: boolean;
  stopped: boolean;
  allowed: string[];
  apps: Array<{ id: string; name: string; never: boolean }>;
  folders: Array<{ path: string; enabled: boolean; [k: string]: unknown }>;
  accessedToday: string[];
  /** Browsers Vixi may use here ("safari" once its switch is on). Absent from an older shell build. */
  browsers?: string[];
  /** The node's view of this computer's approval key. */
  approver: "ready" | "needs_enrolment" | "mismatch" | "unsupported" | "no_key";
  /** The account removed this computer (revoked.json in the node home): the helper stays down until it is connected again. */
  revoked?: boolean;
  /** First-ever setup (never paired here, never removed): the only time the app connects this computer without a click. */
  autoConnect?: boolean;
  /** The shell's supervisor state for the helper. */
  helper?: "unpaired" | "revoked" | "signed_out" | "starting" | "running" | "backoff" | "paused" | "external" | "missing" | "stopped" | null;
  /** The node's own report of its connection to Vixi (its `link` status / link.json), while the helper answers. */
  link?: NodeLink | null;
  /** The account device this computer was paired as (paired.json / tokens.json); absent before pairing or from an older shell. */
  deviceId?: string | null;
}

export interface NodeLink {
  state: "connected" | "connecting" | "backoff" | "revoked" | "stopped" | (string & {});
  /** Unix seconds since when it is in this state. */
  since?: number;
  registered?: boolean;
  instance_status?: string | null;
  last_close_code?: number | null;
  last_error?: string | null;
  next_retry_s?: number | null;
  token_seconds_left?: number;
}

/** `pair_status` and the `pairing` event: where connecting this computer is right now. */
export interface PairStatus {
  state: "idle" | "starting" | "code" | "approved" | "done" | "failed" | "cancelled" | (string & {});
  code?: string;
  url?: string;
  /** Why it failed: "expired", "upgrade_required", another server code, or "failed". */
  reason?: string;
  message?: string;
}
