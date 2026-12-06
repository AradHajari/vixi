// Control-plane client: node pairing, device-signed token refresh, revocation. Mirrors
// python/hermes_node/src/hermes_node/control.py (same endpoints, same 90 s refresh margin).
import { type DeviceKey, jwtExp, refreshSigningString } from "./keys";
import type { KV } from "./store";

export const REFRESH_MARGIN_S = 90;

export class ControlError extends Error {
  /** The server's plain message (without the status prefix) and its clock (unix seconds, from the Date header). */
  constructor(public status: number, public code: string, public detail: string, public serverTime: number | null = null) {
    super(`${status} ${code}: ${detail}`);
  }
}

/** The device was revoked (or its refresh token is no longer valid): forget tokens and pair again. */
export class Revoked extends Error {}

// 401s from /v1/auth/refresh that say nothing about the device: this computer's clock is off (after sleep) or another refresh of
// this device won the race. Retry later; never treat them as a revocation (same list as the Python node's TRANSIENT_AUTH).
export const TRANSIENT_AUTH = ["clock skew too large", "refresh token already rotated"];

export function transientAuth(e: unknown): e is ControlError {
  return e instanceof ControlError && (e.status === 401 || e.status === 403) && TRANSIENT_AUTH.includes(e.detail.trim().toLowerCase());
}

/**
 * True only when the server said in so many words that this device or its refresh token is gone. Any other 401/403 (a proxy,
 * a WAF, a half-deployed server, a wrong clock) keeps the pairing: forgetting it costs the user a whole new approval.
 */
export function explicitlyRevoked(e: unknown): e is ControlError {
  if (!(e instanceof ControlError) || (e.status !== 401 && e.status !== 403)) return false;
  if (TRANSIENT_AUTH.includes(e.detail.trim().toLowerCase())) return false;
  return e.code === "revoked" || /device revoked|signed out|invalid refresh token|bad device signature|session expired|account deleted|can't sign in/i.test(e.detail);
}

export interface PairStart { code: string; pairingId: string; expiresIn: number }
export type PairPoll =
  | { state: "pending" }
  /** `reason` (newer servers): "denied" = said no on the approving device, "cancelled" = withdrawn here. */
  | { state: "expired"; reason?: "denied" | "cancelled" }
  /** `approvedBy` (newer servers): the approving account, its email already masked ("a•••@d.com"). */
  | { state: "approved"; deviceId?: string; accessToken?: string; refreshToken?: string; approvedBy?: { email?: string; name?: string } | null };

export class ControlClient {
  constructor(public apiUrl: string, private f: typeof fetch = (...a) => fetch(...a)) {
    this.apiUrl = apiUrl.replace(/\/+$/, "");
  }

  private async req<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await this.f(`${this.apiUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 400) {
      let err: { code?: string; message?: string } = {};
      try {
        err = ((await r.json()) as { error?: typeof err }).error ?? {};
      } catch { /* not JSON */ }
      const date = Date.parse(r.headers?.get?.("date") ?? "");
      throw new ControlError(r.status, err.code ?? "http_error", err.message ?? r.statusText, Number.isFinite(date) ? Math.floor(date / 1000) : null);
    }
    if (r.status === 204) return undefined as T;
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  pairStart(name: string, os: string, publicKey: string): Promise<PairStart> {
    return this.req("POST", "/v1/nodes/pair/start", { name: name.slice(0, 80), os: os.slice(0, 40), publicKey });
  }

  pairPoll(pairingId: string): Promise<PairPoll> {
    return this.req("POST", "/v1/nodes/pair/poll", { pairingId });
  }

  /** Withdraws a code nobody approved yet, so it stops working at once. Callers ignore failures (an older server: 404). */
  pairCancel(pairingId: string): Promise<unknown> {
    return this.req("POST", "/v1/nodes/pair/cancel", { pairingId });
  }

  async refresh(key: DeviceKey, deviceId: string, refreshToken: string, nowMs: number): Promise<RefreshResult> {
    const post = (ts: number) =>
      this.req<RefreshResult>("POST", "/v1/auth/refresh", { deviceId, refreshToken, ts, sig: key.sign(refreshSigningString(deviceId, ts)) });
    try {
      return await post(Math.floor(nowMs / 1000));
    } catch (e) {
      // This computer's clock is off: sign once more with the server's own time (its Date header). The signature still needs the
      // device key, so this only corrects the clock.
      if (!(transientAuth(e) && /skew/i.test(e.detail) && e.serverTime)) throw e;
      return post(e.serverTime);
    }
  }

  /** Revoke this device: `DELETE /v1/devices/<id>`, falling back to `POST /v1/auth/logout`. */
  async revoke(deviceId: string, accessToken: string): Promise<void> {
    try {
      await this.req("DELETE", `/v1/devices/${encodeURIComponent(deviceId)}`, undefined, accessToken);
    } catch (e) {
      if (e instanceof ControlError && e.status === 401) return; // already revoked
      if (e instanceof ControlError && e.status === 404) return;
      await this.req("POST", "/v1/auth/logout", undefined, accessToken).catch((e2: unknown) => {
        if (!(e2 instanceof ControlError && e2.status === 401)) throw e2;
      });
    }
  }
}

export interface RefreshResult { accessToken: string; refreshToken: string; device: { id: string }; expiresIn?: number }

export interface Tokens { deviceId: string; accessToken: string; refreshToken: string }

const TOKENS = "tokens";

/** Holds the device tokens (chrome.storage.local `tokens`) and refreshes them ~90 s before expiry. */
export class TokenManager {
  tokens: Tokens | null = null;
  /** Called after every successful refresh (the node sends the new token in-band on the open socket). */
  onRefreshed: ((t: Tokens) => void) | null = null;
  private inflight: Promise<void> | null = null;

  constructor(
    private kv: KV,
    private control: () => ControlClient,
    private key: () => Promise<DeviceKey>,
    private now: () => number = Date.now,
    /** Serialises refreshes across extension contexts (worker, popup, options): navigator.locks in Chrome. */
    private lock: <T>(fn: () => Promise<T>) => Promise<T> = defaultLock,
  ) {}

  async load(): Promise<Tokens | null> {
    const t = await this.kv.get<Tokens>(TOKENS);
    this.tokens = t && t.deviceId && t.accessToken && t.refreshToken ? t : null;
    return this.tokens;
  }

  /**
   * Storage first, memory second: the server has already rotated the refresh token, so a worker that dies between the two must
   * find the new one on disk (the old one would look like token reuse and sign the device out).
   */
  async save(t: Tokens): Promise<void> {
    // Retried: the tokens still work from memory until the worker sleeps, but then the stored (rotated) pair would be lost.
    for (let i = 0; ; i++) {
      try {
        await this.kv.set(TOKENS, t);
        break;
      } catch (e) {
        if (i >= 2) break;
        await new Promise((r) => setTimeout(r, 50 * (i + 1)));
        void e;
      }
    }
    this.tokens = t;
  }

  async clear(): Promise<void> {
    this.tokens = null;
    await this.kv.remove(TOKENS);
  }

  get deviceId(): string | null {
    return this.tokens?.deviceId ?? null;
  }

  /** Seconds until the access token expires (0 when unknown). */
  secondsLeft(): number {
    const exp = this.tokens ? jwtExp(this.tokens.accessToken) : null;
    return exp ? exp - this.now() / 1000 : 0;
  }

  /** Milliseconds until the next scheduled refresh (≥ 5 s), like the Python node's `_refresher`. */
  msUntilRefresh(): number {
    return Math.max(5, this.secondsLeft() - REFRESH_MARGIN_S + 1) * 1000;
  }

  async accessToken(): Promise<string> {
    if (!this.tokens) await this.load();
    if (!this.tokens) throw new Revoked("not paired");
    if (this.secondsLeft() <= REFRESH_MARGIN_S) await this.refresh();
    return this.tokens!.accessToken;
  }

  refresh(force = false): Promise<void> {
    if (this.inflight) return this.inflight;
    this.inflight = this.lock(async () => {
      // Inside the lock: another context (or an earlier worker) may have rotated the tokens while we waited. Read storage, and if
      // the pair there is newer than ours, use it instead of spending the (already rotated) refresh token again.
      const before = this.tokens?.refreshToken;
      await this.load().catch(() => undefined);
      const t = this.tokens;
      if (!t) throw new Revoked("not paired");
      if (before && t.refreshToken !== before && this.secondsLeft() > REFRESH_MARGIN_S) return;
      if (!force && this.secondsLeft() > REFRESH_MARGIN_S) return;
      let r: RefreshResult;
      try {
        r = await this.control().refresh(await this.key(), t.deviceId, t.refreshToken, this.now());
      } catch (e) {
        if (explicitlyRevoked(e)) throw new Revoked(e.detail);
        // Lost a refresh race: pick up what the winner stored, then let the caller retry.
        if (transientAuth(e)) await this.load().catch(() => undefined);
        throw e;
      }
      // A 200 that is not a token pair (captive portal, half-deployed proxy) must never overwrite the stored pair.
      if (!r || typeof r.accessToken !== "string" || !r.accessToken || typeof r.refreshToken !== "string" || !r.refreshToken) {
        throw new ControlError(502, "bad_response", "the refresh answer had no tokens");
      }
      const next = { deviceId: r.device?.id ?? t.deviceId, accessToken: r.accessToken, refreshToken: r.refreshToken };
      await this.save(next);
      this.onRefreshed?.(next);
    }).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }
}

/** navigator.locks where it exists (service worker, popup and options share one lock); otherwise no cross-context lock. */
function defaultLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: { request: (name: string, cb: () => Promise<T>) => Promise<T> } } }).navigator?.locks;
  return locks ? locks.request("vixi-token-refresh", fn) : fn();
}
