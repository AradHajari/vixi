// ONE store for "which of my devices exist and which are online" (contract C). Every surface reads it: the chat's device
// picker, header chips, the sidebar's dots and filter menu, the origin badge, Devices and its Computers card.
// Fed by: the instance's computers list + control's device rows (`refresh`), the `device.presence` socket event
// (`applyPresence`, at once), and a refetch whenever the socket reopens or the app comes back to the front (the owner
// calls `refresh`). Keyed by user id: switching accounts empties it, so one account never sees another's computers.
// Headless (no React, no DOM): the web UI and the Expo app both wrap it.
import type { ComputerNode, Device } from "@hermes/protocol";
import { mergePairedComputers } from "./computers";

/** `device.presence` body (contract C). `at` is ISO time. */
export interface DevicePresence { deviceId: string; online: boolean; at?: string }
export function isDevicePresence(b: unknown): b is DevicePresence {
  const o = b as Partial<DevicePresence> | null;
  return !!o && typeof o === "object" && typeof o.deviceId === "string" && !!o.deviceId && typeof o.online === "boolean";
}

export interface DeviceStoreState {
  userId: string | null;
  /**
   * The account's computers and paired browsers with live state, online flags already corrected by newer presence
   * events. null = nothing loaded yet (or everything failed so far): show a loading state, never "no computers".
   */
  computers: ComputerNode[] | null;
  /** Every signed-in device of the account (control's rows); null = not loaded. */
  devices: Device[] | null;
  /**
   * Where `computers` came from: "live" = the instance answered; "paired" = only control's device rows (Vixi is asleep,
   * waking or in line, so no live computer status); null = not loaded.
   */
  source: "live" | "paired" | null;
  /** Why the last refresh could not reach the instance (null when it did). The paired list may still be shown. */
  error: unknown;
  /** Why the last refresh could not read control's device rows (null when it did). */
  devicesError: unknown;
  /** Bumped on every change (cheap memo key). */
  version: number;
}

export interface DeviceStoreClient {
  nodes(): Promise<ComputerNode[]>;
  devices(): Promise<Device[]>;
}

const EMPTY: DeviceStoreState = { userId: null, computers: null, devices: null, source: null, error: null, devicesError: null, version: 0 };
const ms = (v: string | number | null | undefined): number => {
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v) { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }
  return 0;
};

export class DeviceStore {
  private state: DeviceStoreState = EMPTY;
  private subs = new Set<() => void>();
  /** Raw lists as last fetched (presence is applied on top when the state is built). */
  private nodes: ComputerNode[] | null = null;
  private rows: Device[] | null = null;
  private loadedAt = 0;
  /** Newest presence event per device: `at` = when it happened (ms), `seen` = when it arrived here. */
  private presence = new Map<string, { online: boolean; at: number; seen: number }>();
  private devicesError: unknown = null;
  private inflight: Promise<void> | null = null;
  private again = false;
  private epoch = 0;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private now: () => number;
  /** Ids revoked here: filtered out of every later answer until a device list without them (or marking them revoked) confirms it. */
  private removed = new Set<string>();
  /** Whether the instance runs: while it is asleep, waking or in line, `nodes()` is not called (it would be held or 429). */
  private instanceRunning: boolean;

  constructor(private client: DeviceStoreClient, opts: { userId?: string | null; now?: () => number; instanceRunning?: boolean } = {}) {
    this.now = opts.now ?? Date.now;
    this.instanceRunning = opts.instanceRunning ?? true;
    if (opts.userId) this.state = { ...EMPTY, userId: opts.userId };
  }

  /** The instance's status changed: only a running one is asked for live computers; turning running reloads at once. */
  setInstanceRunning(running: boolean) {
    if (running === this.instanceRunning) return;
    this.instanceRunning = running;
    if (running) void this.refresh().catch(() => undefined);
  }

  getState = (): DeviceStoreState => this.state;
  subscribe = (cb: () => void): (() => void) => {
    this.subs.add(cb);
    return () => { this.subs.delete(cb); };
  };

  /** Another account (or sign-out: null): everything of the previous one is dropped, in-flight answers included. */
  setUser(userId: string | null) {
    if (userId === this.state.userId) return;
    this.epoch++;
    this.nodes = null; this.rows = null; this.loadedAt = 0; this.presence.clear(); this.devicesError = null; this.removed.clear();
    this.inflight = null; this.again = false;
    if (this.soon) { clearTimeout(this.soon); this.soon = null; }
    this.state = { ...EMPTY, userId, version: this.state.version + 1 };
    this.emit();
  }

  /**
   * Reloads both lists. One request pair at a time: a call while one is running makes it run once more afterwards, and
   * resolves with that. Control's device rows show as soon as they arrive (the instance's answer can be held for a long
   * time while it wakes); the live computer status follows when the instance answers. The instance is not asked at all
   * while it is not running. A failed instance read keeps the last live list when there is one, else falls back to the
   * paired computers from control's device rows, so a waking Vixi never reads as "you have no computers".
   */
  refresh(): Promise<void> {
    if (this.inflight) { this.again = true; return this.inflight; }
    const epoch = this.epoch;
    const run = async (): Promise<void> => {
      const started = this.now();
      const askNodes = this.instanceRunning;
      const nodesP = askNodes ? Promise.resolve().then(() => this.client.nodes()) : null;
      nodesP?.catch(() => undefined);
      const d = await this.client.devices().then((value) => ({ ok: true as const, value }), (reason: unknown) => ({ ok: false as const, reason }));
      if (epoch !== this.epoch) return;
      if (d.ok && Array.isArray(d.value)) {
        // The server confirms a revoke once its list no longer has the device (or marks it revoked).
        for (const id of [...this.removed]) { const row = d.value.find((x) => x.id === id); if (!row || row.revokedAt) this.removed.delete(id); }
        this.rows = d.value;
      }
      this.devicesError = d.ok ? null : d.reason ?? new Error("unreachable");
      if (!nodesP) { this.build(null, false); if (this.again) { this.again = false; return run(); } return; }
      this.build(this.state.error, this.state.source === "live");
      const n = await nodesP.then((value) => ({ ok: true as const, value }), (reason: unknown) => ({ ok: false as const, reason }));
      if (epoch !== this.epoch) return;
      if (n.ok) { this.nodes = n.value; this.loadedAt = started; }
      this.build(n.ok ? null : n.reason ?? new Error("unreachable"), n.ok);
      if (this.again) { this.again = false; return run(); }
    };
    this.inflight = run().finally(() => { if (epoch === this.epoch) this.inflight = null; });
    return this.inflight;
  }

  /** `refresh`, a moment from now, once (several events in a row cost one reload). */
  refreshSoon(delayMs = 1_200) {
    if (this.soon) return;
    this.soon = setTimeout(() => { this.soon = null; void this.refresh().catch(() => undefined); }, delayMs);
  }

  /**
   * A `device.presence` event: the flag changes now. Coming online also reloads the lists shortly after (the computer's
   * live status only exists on the instance), and so does an event about a device this store has never seen (just paired).
   */
  applyPresence(p: unknown) {
    if (!isDevicePresence(p)) return;
    const at = ms(p.at) || this.now();
    const prev = this.presence.get(p.deviceId);
    if (prev && prev.at > at) return; // an older event arriving late
    this.presence.set(p.deviceId, { online: p.online, at, seen: this.now() });
    const known = !!this.state.computers?.some((c) => c.id === p.deviceId) || !!this.rows?.some((d) => d.id === p.deviceId);
    this.build(this.state.error, this.state.source === "live");
    if (p.online || !known) this.refreshSoon();
  }

  /** A device was revoked here: it leaves every surface now (the next refresh confirms it). */
  remove(deviceId: string) {
    this.removed.add(deviceId);
    this.nodes = this.nodes?.filter((n) => n.id !== deviceId) ?? null;
    this.rows = this.rows?.filter((d) => d.id !== deviceId) ?? null;
    this.presence.delete(deviceId);
    this.build(this.state.error, this.state.source === "live");
  }

  /** A device was renamed here: the new name shows now. */
  rename(deviceId: string, name: string) {
    this.nodes = this.nodes?.map((n) => (n.id === deviceId ? { ...n, name } : n)) ?? null;
    this.rows = this.rows?.map((d) => (d.id === deviceId ? { ...d, name } : d)) ?? null;
    this.build(this.state.error, this.state.source === "live");
  }

  /** Online right now as far as this store knows; undefined = a device it has no word on (use the caller's own hint). */
  online(deviceId: string | null | undefined): boolean | undefined {
    if (!deviceId) return undefined;
    const c = this.state.computers?.find((x) => x.id === deviceId);
    if (c) return c.online;
    const p = this.presence.get(deviceId);
    if (p) return p.online;
    // Phones and browsers: control's own flag on the device row, when this server sends one.
    const row = this.rows?.find((x) => x.id === deviceId) as (Device & { online?: unknown }) | undefined;
    return typeof row?.online === "boolean" ? row.online : undefined;
  }

  /** When the device was last known online (epoch ms); null = unknown. */
  lastSeen(deviceId: string): number | null {
    const p = this.presence.get(deviceId);
    const c = this.state.computers?.find((x) => x.id === deviceId);
    const d = this.rows?.find((x) => x.id === deviceId);
    const t = Math.max(p ? p.at : 0, ms(c?.last_seen), ms(d?.lastSeenAt));
    return t > 0 ? t : null;
  }

  /** The owner is going away: timers stop and a running refresh no longer lands (the store can still be used again). */
  dispose() {
    this.epoch++;
    this.inflight = null; this.again = false;
    if (this.soon) { clearTimeout(this.soon); this.soon = null; }
    this.subs.clear();
  }

  private build(error: unknown, live: boolean) {
    // A presence event newer than the list it is applied to wins; an older one was already folded into that list.
    const flag = (id: string, fallback: boolean): boolean => {
      const p = this.presence.get(id);
      return p && p.seen >= this.loadedAt ? p.online : fallback;
    };
    let computers: ComputerNode[] | null = null;
    let source: DeviceStoreState["source"] = null;
    if (this.nodes && (live || this.state.source === "live")) {
      // The instance could not be reached this time but answered before: its last answer beats an all-offline list.
      computers = mergePairedComputers(this.nodes, this.rows);
      source = "live";
    } else if (this.rows) {
      computers = mergePairedComputers([], this.rows);
      source = "paired";
    }
    if (computers) {
      // A computer whose device row says revoked is gone, even while the instance still lists it.
      const revoked = new Set([...(this.rows ?? []).filter((d) => d.revokedAt).map((d) => d.id), ...this.removed]);
      computers = computers.filter((c) => !revoked.has(c.id))
        .map((c) => { const on = flag(c.id, c.online); return on === c.online ? c : { ...c, online: on }; });
    }
    const rows = this.rows && this.removed.size ? this.rows.filter((d) => !this.removed.has(d.id)) : this.rows;
    this.state = { userId: this.state.userId, computers, devices: rows, source, error, devicesError: this.devicesError, version: this.state.version + 1 };
    this.emit();
  }

  private emit() { for (const cb of [...this.subs]) { try { cb(); } catch { /* one listener's bug is its own */ } } }
}
