// The browser node: settings, config discovery, pairing, tokens, the edge connection with reconnect/backoff,
// revocation, pause, and the status the popup shows. Chrome specifics are injected (see index.ts) so this
// runs under tests with fakes.
import { type ServerConfig, type Settings, ConfigError, DEFAULT_SETTINGS, defaultDeviceName, customConfig, discover, siteOrigin, wsUrl } from "./config";
import { Connection, type WsCtor } from "./connection";
import { ControlClient, ControlError, Revoked, TokenManager, transientAuth } from "./control";
import { type Activity, Dispatcher, type ToolFn } from "./hnp";
import { type DeviceKey, loadOrCreateDeviceKey } from "./keys";
import type { KV } from "./store";
import { type Status, SETTINGS_KEY, STATUS_KEY } from "../shared/types";

export const CAPS = ["browser", "browser.chrome"];
const PAIRING = "pairing";
const PAIRED = "paired";
const CONFIG = "config";
const CONFIG_MAX_AGE_MS = 60 * 60_000;
/** Contract B: how long running calls and finished results survive without a registered socket. */
export const RECONNECT_GRACE_MS = 45_000;
const BUFFER_MAX = 32;
const BUFFER_TTL_MS = 120_000;
const CLOSE_REVOKED = 4003;
const CLOSE_TOKEN_EXPIRED = 4004;
/** The edge replaced this socket (4001) or the instance went to sleep (4002): come back at once, there is nothing to back off from. */
const CLOSE_REPLACED = 4001;
const CLOSE_SLEEPING = 4002;
/** A socket that has not opened by now is stuck (a dead network never answers the TCP handshake): drop it and retry. */
export const CONNECT_TIMEOUT_MS = 15_000;
const AUTO_PAIR_KEY = "autoPairAt";
/** After a sign-out the extension opens the connect page by itself, at most once per this long. */
export const AUTO_PAIR_THROTTLE_MS = 12 * 60 * 60_000;

/** What to tell the popup about a failed attempt: a kind, never the raw error. */
export function failureReason(e: unknown): "network" | "server" | "clock" {
  if (transientAuth(e) && /skew/i.test(e.detail)) return "clock";
  if (e instanceof ControlError && (e.status >= 500 || e.status === 429 || e.status === 408)) return "server";
  if (e instanceof ControlError) return "server";
  if (e instanceof ConfigError && /answered HTTP/.test(e.message)) return "server";
  return "network";
}

interface Buffered { at: number; callId: string; rpcId: unknown; response: Record<string, unknown> }

interface PairingState { code: string; pairingId: string; expiresAt: number; url: string; apiUrl: string; origin: string; appUrl: string }
interface Paired { origin: string; apiUrl: string; edgeUrl: string; appUrl: string; /** masked email of the approving account */ account?: string | null }

/** `reconnecting`: the socket dropped a moment ago; Vixi's tabs and running calls are kept until the grace runs out. */
export type Badge = "online" | "busy" | "paused" | "off" | "reconnecting";

export interface NodeDeps {
  local: KV;
  session: KV;
  tools: Record<string, ToolFn>;
  fetch: typeof fetch;
  WebSocket: WsCtor;
  openTab: (url: string) => Promise<void>;
  setBadge: (b: Badge) => void;
  broadcast?: (s: Status) => void;
  tabTitle?: (tab: unknown) => Promise<string | null>;
  version: string;
  userAgent: string;
  os?: string;
  now?: () => number;
  pollIntervalMs?: number;
  heartbeatMs?: number;
  graceMs?: number;
  random?: () => number;
  /** First reconnect pause (doubles up to 30 s); 1 s by default. */
  minBackoffMs?: number;
  connectTimeoutMs?: number;
  /** How long nudge() waits for an answer to its ping before dropping the socket (4 s). */
  probeMs?: number;
  /** Open the connect page by itself after a sign-out (throttled). On by default. */
  autoPair?: boolean;
}

export class BrowserNode {
  status: Status = {
    phase: "unpaired", paused: false, deviceId: null, deviceName: "", server: "", appUrl: null, pairing: null,
    instance: null, registered: false, activity: null, error: null, connectedSince: null, reason: null, lastTest: null,
  };
  conn: Connection | null = null;
  readonly tokens: TokenManager;
  readonly dispatcher: Dispatcher;
  private settingsCache: Settings = { ...DEFAULT_SETTINGS };
  private paired: Paired | null = null;
  private keyP: Promise<DeviceKey> | null = null;
  private connecting: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs: number;
  private nextAttemptAt = 0;
  private lastForcedRefresh = 0;
  /** What that check said about a socket that will not open; kept for the retries until the next check. */
  private lastCheck: Status["reason"] = null;
  private polling: Promise<void> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private buffered: Buffered[] = [];
  private refreshFailures = 0;
  private failStreak = 0;
  private lastNudge = 0;
  private activities = new Map<string, { tool: string; tabTitle: string | null }>();
  private now: () => number;

  constructor(private d: NodeDeps) {
    this.now = d.now ?? Date.now;
    this.backoffMs = d.minBackoffMs ?? 1000;
    this.tokens = new TokenManager(d.local, () => new ControlClient(this.paired?.apiUrl ?? "", d.fetch), () => this.key(), this.now);
    // Contract A: every fresh token goes to the edge in-band, so the open socket outlives the token it was opened with.
    this.tokens.onRefreshed = (t) => {
      if (this.conn?.isOpen) this.conn.sendAuth(t.accessToken);
    };
    this.dispatcher = new Dispatcher({
      tools: d.tools,
      registerParams: () => this.registerParams(),
      notify: (method, params) => this.conn?.notify(method, params),
      isPaused: () => this.settingsCache.paused,
      onActivity: (a) => void this.onActivity(a),
    });
  }

  key(): Promise<DeviceKey> {
    this.keyP ??= loadOrCreateDeviceKey(this.d.local);
    return this.keyP;
  }

  // ------------------------------------------------------------------ settings / status
  async settings(): Promise<Settings> {
    const s = { ...DEFAULT_SETTINGS, ...((await this.d.local.get<Partial<Settings>>(SETTINGS_KEY)) ?? {}) };
    if (!s.deviceName.trim()) s.deviceName = defaultDeviceName(this.d.userAgent);
    this.settingsCache = s;
    return s;
  }

  registerParams(): Record<string, unknown> {
    return {
      node_id: this.tokens.deviceId,
      name: this.settingsCache.deviceName,
      os: this.d.os ?? "chrome",
      caps: CAPS,
      workspaces: [],
      version: this.d.version,
      coders: {},
      policy: {},
      // Contract B: calls still running here (the instance keeps waiting for them) and "this node replays results".
      calls: [...this.dispatcher.running.keys()].sort(),
      resume: true,
    };
  }

  private async setStatus(patch: Partial<Status>) {
    if (patch.error === null && !("reason" in patch)) patch = { ...patch, reason: null };
    this.status = { ...this.status, ...patch, paused: this.settingsCache.paused, deviceName: this.settingsCache.deviceName };
    const s = this.status;
    this.d.setBadge(s.phase !== "online" ? (this.graceTimer ? "reconnecting" : "off") : s.paused ? "paused" : s.activity ? "busy" : "online");
    await this.d.session.set(STATUS_KEY, s).catch(() => undefined);
    this.d.broadcast?.(s);
  }

  async getStatus(): Promise<Status> {
    return this.status;
  }

  // ------------------------------------------------------------------ lifecycle
  async init(): Promise<void> {
    const s = await this.settings();
    this.paired = (await this.d.local.get<Paired>(PAIRED)) ?? null;
    const t = await this.tokens.load();
    if (t && !this.paired) {
      // Killed between saving the tokens and saving `paired` (or a storage hiccup): the server is the configured one; connect() fills in the URLs.
      const origin = siteOrigin(s);
      this.paired = { origin, apiUrl: "", edgeUrl: "", appUrl: origin };
      await this.d.local.set(PAIRED, this.paired).catch(() => undefined);
    }
    const pairing = await this.d.session.get<PairingState>(PAIRING);
    // The worker sleeps and starts again with empty memory: what it last told the user (signed out, a pairing error) is in
    // session storage, and must not turn into a silent "Not connected".
    const last = await this.d.session.get<Status>(STATUS_KEY).catch(() => undefined);
    if (t && this.paired) {
      await this.setStatus({ phase: "connecting", deviceId: t.deviceId, server: this.paired.origin, appUrl: this.paired.appUrl, pairing: null, error: null, account: this.paired.account ?? null });
      void this.ensureConnected();
    } else if (pairing && pairing.expiresAt > this.now()) {
      await this.setStatus({ phase: "pairing", server: pairing.origin, appUrl: pairing.appUrl, pairing: { code: pairing.code, url: pairing.url, expiresAt: pairing.expiresAt } });
      void this.pollPairing();
    } else {
      const kept = last?.phase === "revoked" || last?.phase === "unpaired" ? last : null;
      await this.setStatus({ phase: kept?.phase === "revoked" || this.status.phase === "revoked" ? "revoked" : "unpaired", server: siteOrigin(s), deviceId: null, error: kept?.error ?? this.status.error });
    }
  }

  /** Called by the 1-minute chrome.alarms watchdog (and on worker start-up). */
  async watchdog(): Promise<void> {
    await this.settings();
    if (this.tokens.tokens || (await this.tokens.load())) {
      if (!this.conn?.isOpen && this.now() >= this.nextAttemptAt) {
        this.nextAttemptAt = 0;
        void this.ensureConnected();
      } else if (this.conn?.isOpen && this.tokens.secondsLeft() <= 90) {
        await this.refreshOrRevoke();
      }
      return;
    }
    const pairing = await this.d.session.get<PairingState>(PAIRING);
    if (pairing && !this.polling) void this.pollPairing();
  }

  private async config(origin: string): Promise<ServerConfig> {
    const s = await this.settings();
    if (s.server === "custom" && siteOrigin(s) === origin) return customConfig(s, origin, this.d.fetch, this.now());
    const cached = await this.d.local.get<ServerConfig>(CONFIG);
    if (cached && cached.siteOrigin === origin && this.now() - cached.fetchedAt < CONFIG_MAX_AGE_MS) return cached;
    try {
      const c = await discover(origin, this.d.fetch, this.now());
      await this.d.local.set(CONFIG, c);
      return c;
    } catch (e) {
      if (cached && cached.siteOrigin === origin) return cached;
      throw e;
    }
  }

  // ------------------------------------------------------------------ pairing
  async startPairing(): Promise<Status> {
    const s = await this.settings();
    if (this.tokens.tokens && this.paired) return this.status;
    const origin = siteOrigin(s);
    try {
      const cfg = await this.config(origin);
      const key = await this.key();
      const control = new ControlClient(cfg.apiUrl, this.d.fetch);
      const ps = await control.pairStart(s.deviceName, this.d.os ?? "chrome", key.publicKey);
      const url = `${cfg.appUrl}/app/connect/browser?code=${encodeURIComponent(ps.code)}&name=${encodeURIComponent(s.deviceName)}`;
      const state: PairingState = {
        code: ps.code, pairingId: ps.pairingId, expiresAt: this.now() + (ps.expiresIn ?? 600) * 1000, url,
        apiUrl: cfg.apiUrl, origin, appUrl: cfg.appUrl,
      };
      await this.d.session.set(PAIRING, state);
      await this.setStatus({ phase: "pairing", server: origin, appUrl: cfg.appUrl, pairing: { code: ps.code, url, expiresAt: state.expiresAt }, error: null });
      await this.d.openTab(url).catch(() => undefined);
      void this.pollPairing();
    } catch (e) {
      const msg = e instanceof ConfigError ? e.message : e instanceof ControlError ? `Vixi AI answered: ${e.message}` : `Could not start pairing: ${(e as Error).message}`;
      await this.setStatus({ phase: "unpaired", server: origin, pairing: null, error: msg, reason: failureReason(e) });
    }
    return this.status;
  }

  async cancelPairing(): Promise<Status> {
    const p = await this.d.session.get<PairingState>(PAIRING).catch(() => undefined);
    await this.d.session.remove(PAIRING);
    // The code stops working at once (not in 10 minutes): best effort, an older server just lets it expire.
    if (p) void new ControlClient(p.apiUrl, this.d.fetch).pairCancel(p.pairingId).catch(() => undefined);
    await this.setStatus({ phase: "unpaired", pairing: null, error: null });
    return this.status;
  }

  private pollPairing(): Promise<void> {
    if (this.polling) return this.polling;
    this.polling = (async () => {
      const interval = this.d.pollIntervalMs ?? 2000;
      for (;;) {
        const p = await this.d.session.get<PairingState>(PAIRING);
        if (!p) return;
        if (p.expiresAt + 5000 < this.now()) {
          await this.d.session.remove(PAIRING);
          await this.setStatus({ phase: "unpaired", pairing: null, error: "The code expired. Connect again to get a new one." });
          return;
        }
        await new Promise((r) => setTimeout(r, interval));
        const still = await this.d.session.get<PairingState>(PAIRING);
        if (!still) return;
        if (still.pairingId !== p.pairingId) continue; // cancelled and started again meanwhile: poll the new code now
        let r;
        try {
          r = await new ControlClient(p.apiUrl, this.d.fetch).pairPoll(p.pairingId);
        } catch (e) {
          if (e instanceof ControlError && e.status === 429) await new Promise((res) => setTimeout(res, interval * 3));
          else if (e instanceof ControlError && e.status === 404) {
            await this.d.session.remove(PAIRING);
            await this.setStatus({ phase: "unpaired", pairing: null, error: "Vixi AI no longer knows this code. Connect again." });
            return;
          }
          continue;
        }
        if (r.state === "approved") {
          await this.d.session.remove(PAIRING);
          if (!r.accessToken || !r.refreshToken || !r.deviceId) {
            await this.setStatus({ phase: "unpaired", pairing: null, error: "This code was already used. Connect again." });
            return;
          }
          const cfg = await this.config(p.origin).catch(() => null);
          // Tokens first: the server has handed them out once (a second poll only says "already used"), so they must reach disk
          // before anything else can fail. A worker killed between the two writes restarts with tokens and no `paired`, which init()
          // rebuilds from the settings.
          await this.tokens.save({ deviceId: r.deviceId, accessToken: r.accessToken, refreshToken: r.refreshToken });
          const account = typeof r.approvedBy?.email === "string" ? r.approvedBy.email.slice(0, 120) : null;
          this.paired = { origin: p.origin, apiUrl: p.apiUrl, edgeUrl: cfg?.edgeUrl ?? "", appUrl: p.appUrl, account };
          await this.d.local.set(PAIRED, this.paired);
          await this.setStatus({ phase: "connecting", pairing: null, deviceId: r.deviceId, error: null, account });
          this.backoffMs = this.d.minBackoffMs ?? 1000;
          this.nextAttemptAt = 0;
          void this.ensureConnected();
          return;
        }
        if (r.state === "expired") {
          await this.d.session.remove(PAIRING);
          await this.setStatus({ phase: "unpaired", pairing: null, error: r.reason === "denied"
            ? "The code was declined on your other device. Connect again if that was a mistake."
            : "The code expired. Connect again to get a new one." });
          return;
        }
        // pending: keep the worker's status fresh (an extension API call also keeps the worker alive)
        await this.d.session.set(STATUS_KEY, this.status).catch(() => undefined);
      }
    })().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  // ------------------------------------------------------------------ connection
  ensureConnected(): Promise<void> {
    if (this.connecting) return this.connecting;
    const p: Promise<void> = this.connect().finally(() => {
      if (this.connecting === p) this.connecting = null; // reconnect() may have started a newer attempt meanwhile
    });
    this.connecting = p;
    return p;
  }

  private async connect(): Promise<void> {
    if (this.conn) return; // open or opening; set back to null when it closes
    if (!this.paired || !(this.tokens.tokens || (await this.tokens.load()))) {
      await this.setStatus({ phase: this.status.phase === "revoked" ? "revoked" : "unpaired" });
      return;
    }
    await this.settings();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    let token: string;
    try {
      if (!this.paired.edgeUrl) {
        const c = await this.config(this.paired.origin);
        this.paired = { ...this.paired, edgeUrl: c.edgeUrl, apiUrl: c.apiUrl };
        await this.d.local.set(PAIRED, this.paired);
      }
      token = await this.tokens.accessToken();
    } catch (e) {
      if (e instanceof Revoked) return this.onRevoked(e.message);
      const reason = failureReason(e);
      await this.setStatus({ phase: "offline", reason, error: reason === "clock" ? "This computer's clock looks wrong. Retrying." : `Cannot reach Vixi AI (${(e as Error).message})` });
      return this.scheduleRetry();
    }
    if (this.status.phase !== "online") await this.setStatus({ phase: "connecting", error: null, reason: null });
    const conn = new Connection(wsUrl(this.paired.edgeUrl), token, this.dispatcher, () => this.registerParams(), {
      onOpen: () => {
        void this.setStatus({ phase: "online", error: null, reason: null, connectedSince: this.now(), deviceId: this.tokens.deviceId });
      },
      onPresence: (st) => void this.setStatus({ instance: st, registered: conn.registered }),
      onRegistered: () => {
        this.endGrace();
        this.replayBuffered(conn);
        void this.setStatus({ registered: true });
      },
      onRegisterFailed: () => void this.setStatus({ registered: false }),
      onUndelivered: (req, resp) => this.onUndelivered(req, resp),
    }, this.d.WebSocket, this.d.heartbeatMs);
    this.conn = conn;
    void conn.closed.then((info) => this.onClosed(conn, info));
    const stuck = setTimeout(() => { if (!conn.isOpen) conn.abandon(1006, "connect timeout"); }, this.d.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
    try {
      await conn.opened;
    } catch {
      return; // onClosed handles it
    } finally {
      clearTimeout(stuck);
    }
    this.failStreak = 0;
    this.lastCheck = null;
    this.scheduleRefresh();
  }

  private async onClosed(conn: Connection, info: { code: number; reason: string; opened: boolean }) {
    if (this.conn !== conn) return;
    this.conn = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (info.code === CLOSE_REVOKED) return this.onRevoked("revoked by the server");
    if (!this.tokens.tokens) return; // disconnected on purpose
    // Contract B: a drop is not the end of the work. Running calls go on and Vixi's tabs stay hers until the grace runs out.
    if (info.opened) this.startGrace();
    const lived = this.now() - conn.openedAt;
    if (info.opened && lived > 60_000) this.backoffMs = this.d.minBackoffMs ?? 1000;
    const quick = info.opened && (info.reason === "no pong after wake" || info.code === CLOSE_REPLACED || info.code === CLOSE_SLEEPING || (info.code === CLOSE_TOKEN_EXPIRED && lived > 5000));
    if (quick) {
      // 4004: the edge cut the socket because its token ran out (an old edge, or our in-band refresh did not land).
      // 4001/4002: replaced, or the instance went to sleep. In every case come straight back (the first frame says whether the
      // instance is up), no backoff; a socket that keeps dropping straight away falls into the normal backoff below.
      if (lived > 2000 || info.reason === "no pong after wake") {
        await this.setStatus({ phase: "connecting", registered: false, connectedSince: null, error: null, reason: null, instance: info.code === CLOSE_SLEEPING ? "sleeping" : this.status.instance });
        this.nextAttemptAt = 0;
        void this.ensureConnected();
        return;
      }
    }
    this.failStreak++;
    // A socket that will not open: the reason is what the last check found (asked at most once a minute), so the words do
    // not flip between "not answering" and "check your internet" from one retry to the next.
    let reason: Status["reason"] = info.opened ? (this.failStreak < 2 ? null : "network") : this.lastCheck ?? "network";
    if (!info.opened && this.now() - this.lastForcedRefresh > 60_000) {
      // The upgrade failed: browsers hide the HTTP status, so make sure the token is not the reason. Only an explicit
      // "revoked" answer forgets the pairing; a wrong clock or a lost refresh race is retried.
      this.lastForcedRefresh = this.now();
      try {
        await this.tokens.refresh(true);
        reason = "server"; // the control plane answered, so the network is fine: the edge is the one not answering
      } catch (e) {
        if (e instanceof Revoked) return this.onRevoked(e.message);
        reason = failureReason(e);
      }
      this.lastCheck = reason;
    }
    await this.setStatus({ phase: "offline", registered: false, connectedSince: null, reason, error: info.opened ? null : "Cannot reach Vixi AI; retrying" });
    this.scheduleRetry();
  }

  // ------------------------------------------------------------------ Contract B: calls survive a short disconnect
  private startGrace() {
    if (this.graceTimer) return;
    // Nobody is watching a screen-control call without a socket: stop those at once (this node has none today).
    this.dispatcher.cancelRunning("the connection to Vixi dropped", (tool) => tool.startsWith("computer."));
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.dispatcher.cancelRunning("the connection to Vixi stayed down");
      this.buffered = [];
      void this.setStatus({}); // the badge turns "off" now, which releases Vixi's tabs
    }, this.d.graceMs ?? RECONNECT_GRACE_MS);
  }

  private endGrace() {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  /** A tool call finished after the socket it arrived on had closed. */
  private onUndelivered(req: Record<string, unknown>, response: Record<string, unknown>) {
    const callId = (req.params as { call_id?: unknown } | undefined)?.call_id;
    if (req.method !== "tool.invoke" || typeof callId !== "string") return;
    // Already back and registered: the instance still waits on the original request id.
    if (this.conn?.isOpen && this.conn.registered) return this.conn.sendRpc(response);
    const now = this.now();
    this.buffered = this.buffered.filter((b) => now - b.at < BUFFER_TTL_MS && b.callId !== callId);
    this.buffered.push({ at: now, callId, rpcId: req.id, response });
    if (this.buffered.length > BUFFER_MAX) this.buffered.splice(0, this.buffered.length - BUFFER_MAX);
  }

  /** After the register answer: one `tool.result` notification per result that finished while we were away. */
  private replayBuffered(conn: Connection) {
    const now = this.now();
    const items = this.buffered.filter((b) => now - b.at < BUFFER_TTL_MS);
    this.buffered = [];
    for (const b of items) {
      const out = "error" in b.response ? { error: b.response.error } : { result: b.response.result };
      conn.notify("tool.result", { call_id: b.callId, rpc_id: b.rpcId, ...out });
    }
  }

  private scheduleRetry() {
    const rnd = this.d.random ?? Math.random;
    const delay = Math.min(this.backoffMs, 30_000) * (0.8 + 0.4 * rnd());
    this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
    this.nextAttemptAt = this.now() + delay;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.ensureConnected();
    }, delay);
  }

  private scheduleRefresh() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    // After a failed refresh (offline, wrong clock, lost race) try again with a growing pause instead of every 5 s.
    const wait = this.refreshFailures ? Math.min(5000 * 2 ** this.refreshFailures, 60_000) : this.tokens.msUntilRefresh();
    this.refreshTimer = setTimeout(() => void this.refreshOrRevoke().then(() => this.conn?.isOpen && this.scheduleRefresh()), wait);
  }

  /** Refreshes when the token is close to expiry. Only an explicit "revoked" answer forgets the pairing. */
  private async refreshOrRevoke() {
    try {
      await this.tokens.accessToken();
      this.refreshFailures = 0;
    } catch (e) {
      if (e instanceof Revoked) await this.onRevoked(e.message);
      else this.refreshFailures++;
    }
  }

  private async onRevoked(reason: string) {
    await this.forget();
    await this.setStatus({ phase: "revoked", account: null, deviceId: null, pairing: null, instance: null, registered: false, connectedSince: null, reason: null, error: `Disconnected: this browser was removed from your Vixi AI (${reason}).` });
    if (this.d.autoPair !== false) await this.offerPairing();
  }

  /**
   * After a sign-out the extension does not stay silently disconnected: it opens the connect page once (throttled, so a user who
   * removed the browser on purpose is not nagged), and the popup offers "Connect" the rest of the time.
   */
  private async offerPairing(): Promise<void> {
    const last = (await this.d.local.get<number>(AUTO_PAIR_KEY).catch(() => undefined)) ?? 0;
    if (this.now() - last < AUTO_PAIR_THROTTLE_MS) return;
    await this.d.local.set(AUTO_PAIR_KEY, this.now()).catch(() => undefined);
    if (this.status.phase === "revoked") await this.startPairing();
  }

  private async forget() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.retryTimer = this.refreshTimer = null;
    this.endGrace();
    this.buffered = [];
    this.refreshFailures = 0;
    await this.tokens.clear();
    await this.d.local.remove(PAIRED);
    this.paired = null;
    const c = this.conn;
    this.conn = null;
    c?.close(1000, "forget");
    this.dispatcher.cancelRunning("this browser was disconnected from Vixi");
  }

  async disconnect(): Promise<Status> {
    const t = this.tokens.tokens;
    const apiUrl = this.paired?.apiUrl;
    if (t && apiUrl) {
      try {
        const token = await this.tokens.accessToken();
        await new ControlClient(apiUrl, this.d.fetch).revoke(this.tokens.deviceId ?? t.deviceId, token);
      } catch { /* offline or already revoked: forget locally anyway */ }
    }
    await this.forget();
    const s = await this.settings();
    await this.setStatus({ phase: "unpaired", deviceId: null, instance: null, registered: false, connectedSince: null, error: null, server: siteOrigin(s), activity: null, account: null });
    return this.status;
  }

  async setPaused(paused: boolean): Promise<Status> {
    const raw = (await this.d.local.get<Partial<Settings>>(SETTINGS_KEY)) ?? {};
    await this.d.local.set(SETTINGS_KEY, { ...raw, paused });
    await this.settings();
    await this.setStatus({});
    return this.status;
  }

  async settingsChanged(): Promise<Status> {
    const prevName = this.settingsCache.deviceName;
    const s = await this.settings();
    const moved = s.server === "custom" && !!s.customServer && !!this.paired?.apiUrl && (s.customServer.apiUrl !== this.paired.apiUrl || s.customServer.edgeUrl !== this.paired.edgeUrl);
    const pairing = await this.d.session.get<PairingState>(PAIRING);
    if (pairing && pairing.origin !== siteOrigin(s)) await this.cancelPairing();
    if (this.paired && (siteOrigin(s) !== this.paired.origin || moved)) {
      // Switched servers (or confirmed other endpoints): this pairing belongs to the old one, which alone gets its sign-out.
      await this.disconnect();
      return this.status;
    }
    if (!this.paired) await this.setStatus({ server: siteOrigin(s) });
    else await this.setStatus({});
    if (prevName !== s.deviceName && this.conn?.isOpen) void this.conn.register();
    return this.status;
  }

  /**
   * The browser woke up, went online, the user came back, or a tab became active: the fast path that does not wait for the
   * 1-minute alarm (a service worker gets no `online` event). Throttled to once per 3 s.
   *  - no socket: try now, with the backoff forgotten;
   *  - a socket that claims to be open: it may be half-dead after sleep, so ping it and drop it if nothing answers.
   */
  async nudge(): Promise<void> {
    const now = this.now();
    if (now - this.lastNudge < 3000) return;
    this.lastNudge = now;
    await this.settings();
    if (!(this.tokens.tokens || (await this.tokens.load()))) {
      const pairing = await this.d.session.get<PairingState>(PAIRING);
      if (pairing && !this.polling) void this.pollPairing();
      return;
    }
    if (this.conn?.isOpen) {
      void this.conn.probe(this.d.probeMs);
      if (this.tokens.secondsLeft() <= 90) await this.refreshOrRevoke();
    } else if (!this.conn) {
      this.backoffMs = this.d.minBackoffMs ?? 1000;
      this.nextAttemptAt = 0;
      void this.ensureConnected();
    }
  }

  /** The popup's "Test connection": is the line to Vixi alive right now? Reconnects first when it is not. */
  async testConnection(): Promise<Status> {
    let ok = false;
    if (this.conn?.isOpen) ok = await this.conn.probe(this.d.probeMs);
    else if (this.tokens.tokens || (await this.tokens.load())) {
      await this.reconnect();
      ok = !!this.conn?.isOpen;
    }
    await this.setStatus({ lastTest: { ok, at: this.now() } });
    return this.status;
  }

  /** The popup's "Reconnect": try now, without the backoff, and give up on a socket that is stuck opening. */
  async reconnect(): Promise<Status> {
    this.backoffMs = this.d.minBackoffMs ?? 1000;
    this.nextAttemptAt = 0;
    const stuck = this.conn;
    if (stuck && !stuck.isOpen) {
      this.conn = null;
      // The attempt that made this socket is still awaiting its open: forget it, or ensureConnected() would hand back that
      // promise and no new socket would be made (its onClosed ignores the abandoned socket, so no retry either).
      this.connecting = null;
      stuck.close(1000, "retry");
    }
    await this.ensureConnected();
    return this.status;
  }

  // ------------------------------------------------------------------ activity
  private async onActivity(a: Activity) {
    if (a.phase === "start") {
      // Registered at once, titled later: a call that ends while the tab title is still being looked up must not be re-added
      // afterwards (that left "Vixi is using this browser" on for good; TST-EXT-010).
      this.activities.set(a.callId, { tool: a.tool, tabTitle: null });
      if (a.args.tab != null && this.d.tabTitle) {
        void this.d.tabTitle(a.args.tab).catch(() => null).then(async (title) => {
          const cur = this.activities.get(a.callId);
          if (!cur || !title) return; // already finished (or untitled)
          this.activities.set(a.callId, { ...cur, tabTitle: title });
          await this.setStatus({ activity: [...this.activities.values()].pop() ?? null });
        });
      }
    } else this.activities.delete(a.callId);
    const last = [...this.activities.values()].pop() ?? null;
    await this.setStatus({ activity: last });
  }
}
