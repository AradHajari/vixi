// Shared runtime state, helpers, and metrics for the edge server modules.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import type { InstanceState } from "@hermes/protocol";
import type { Bus } from "./bus.ts";
import type { EdgeConfig } from "./config.ts";
import type { Control } from "./control.ts";
import { makeOriginMatcher } from "./cors.ts";
import { RateLimiter } from "./ratelimit.ts";
import { Tunnel } from "./tunnel.ts";
import { closeCodeMetrics, type ConnMeta } from "./conn.ts";
import { InflightCounter } from "./inflight.ts";
import { createDevicePresence, type PresenceStore } from "./presence.ts";
import { makeVerifier } from "./auth.ts";
import { mediaKey } from "./media-url.ts";

export type Logger = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;
export const jsonLogger: Logger = (level, msg, fields) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }));

export interface EdgeDeps {
  config: EdgeConfig;
  control: Control;
  bus: Bus;
  log?: Logger;
  /** Redis side of device presence (contract C); absent in tests and without REDIS_URL. */
  presenceStore?: PresenceStore | null;
}

export interface ClientConn extends ConnMeta {
  ws: WebSocket;
  userId: string;
  deviceId: string;
  alive: boolean;
  msgWindow: number;
  msgCount: number;
}

export interface Held {
  resolve(t: Tunnel): void;
  reject(code: "timeout" | "wake_failed" | "capacity" | "shutdown", retryAfterSec?: number): void;
  timer: NodeJS.Timeout;
  rearm?(ms: number): void;
}

/** Per-environment prefix: staging and production share one Redis server and pub/sub is server-wide. */
export const PREFIX = process.env.REDIS_CHANNEL_PREFIX || "hermes";
export const USER_CHANNEL = (id: string) => `${PREFIX}:user:${id}`;
export const REVOCATIONS_CHANNEL = `${PREFIX}:revocations`;
export const INSTANCE_REFRESH_CHANNEL = `${PREFIX}:instance-refresh`;
/** Control's durable copy of the revocation feed (services/control/src/lib/events.ts REVOKED_SET). */
export const REVOKED_SET = `${PREFIX}:revoked-devices`;
/** A computer running the agent tunnels as `runner:<instanceId>` (control orchestrator.tunnelAuth). */
export const RUNNER_PREFIX = "runner:";

/**
 * Cap per-client WebSocket send buffer before cutting a stalled/dead client socket.
 * Prevents a dead TCP connection from accumulating megabytes of queued frames before keepalive fires.
 */
export const MAX_CLIENT_WS_BUFFERED = 2 * 1024 * 1024;

/** `event.type` of a relayed `swarm.event`: a swarm / subagent event or a helper's `approval.*` (SWARM.md §14.2). */
export const TUNNEL_SWARM_EVENT_TYPE = /^(subagent|swarm|approval)\.[a-z_.]{1,50}$/;

/** How long Redis may be down before /readyz reports the edge unready (a reconnect blip is not an outage). */
export const READY_REDIS_GRACE_MS = 30_000;
/** The seen beat: connected devices stay "seen" (control's node online window is 10 min). */
export const SEEN_BEAT_MS = 4 * 60_000;

/**
 * The only `/u/*` calls a scoped device token (`scp` claim: a paired computer or a browser extension) may make; everything
 * else is 403 `device_scope`. From python/hermes_node sessions.py (chats started on the computer): create a chat, tag its
 * origin, read its state, send a message, follow its stream, stop a run. The browser extension calls nothing under /u.
 */
const DEVICE_SCOPE_PATHS: Record<string, Array<[method: string, path: RegExp]>> = {
  node: [
    ["POST", /^\/api\/sessions$/],
    ["PUT", /^\/hermes-cloud\/sessions\/[^/]+\/meta$/],
    ["GET", /^\/hermes-cloud\/sessions\/[^/]+\/state$/],
    ["POST", /^\/hermes-cloud\/sessions\/[^/]+\/messages$/],
    ["GET", /^\/hermes-cloud\/sessions\/[^/]+\/stream$/],
    ["POST", /^\/v1\/runs\/[^/]+\/stop$/],
  ],
};

export function deviceScopeAllows(scope: string, method: string, decodedPath: string): boolean {
  return (DEVICE_SCOPE_PATHS[scope] ?? []).some(([m, re]) => m === method.toUpperCase() && re.test(decodedPath));
}

/** Traefik appends the peer to x-forwarded-for, so the last entry is the one a client can't forge. */
export function clientIp(req: IncomingMessage): string {
  const xff = String(req.headers["x-forwarded-for"] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return xff[xff.length - 1] ?? req.socket.remoteAddress ?? "?";
}

export function errBody(code: string, message: string) {
  return JSON.stringify({ error: { code, message } });
}

export function sendErr(res: ServerResponse, status: number, code: string, message: string, extra: Record<string, string> = {}) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { "content-type": "application/json", ...extra }).end(errBody(code, message));
}

export function rejectUpgrade(socket: Duplex, status: number, code: string, message: string) {
  const body = errBody(code, message);
  const text = status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : status === 404 ? "Not Found" : status === 429 ? "Too Many Requests" : "Error";
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  } finally { socket.destroy(); }
}

export function blankState(status: InstanceState["status"]): InstanceState {
  return { status, lastActiveAt: null, wokeAt: null, image: null, node: null };
}

export function isJsonRpcRequest(f: unknown): f is { id: string | number; method: string } {
  return !!f && typeof f === "object" && "method" in f && "id" in f && (f as { id: unknown }).id !== null && (f as { id: unknown }).id !== undefined;
}

/** Runs `fn` once per item, each at a random delay in [0, windowMs): spreads a beat's calls instead of one burst. */
export function spreadCalls<T>(items: Iterable<T>, windowMs: number, fn: (x: T) => void, timers: Set<NodeJS.Timeout>, rand = Math.random) {
  for (const x of items) {
    const t = setTimeout(() => { timers.delete(t); fn(x); }, Math.floor(rand() * windowMs));
    t.unref();
    timers.add(t);
  }
}

export class Metrics {
  publicLinkRequests = 0; publicLinkRejected = 0;
  requests = 0; requestsHeld = 0; requestsTimedOut = 0; requests4xx = 0; requests5xx = 0; requestsReplayed = 0; cancels = 0;
  wakes = 0; wakeFailures = 0; wakesQueued = 0; wakeLatencyMs: number[] = [];
  tunnelsOpened = 0; tunnelsReplaced = 0; tunnelsDead = 0; tunnelsRevoked = 0;
  /** Client socket closes by WebSocket close code. */
  socketsClosed = new Map<number, number>();
  streamsStalled = 0;
  socketsOpened = 0; revocations = 0; handsToInstance = 0; handsToDevice = 0; handsUndeliverable = 0; handsDeviceOffline = 0;
  /** `x-hermes-no-wake` reads answered `asleep` instead of waking the instance. */
  requestsAsleep = 0;
  /** Instance `{t:"event"}` frames published on the person's channel, and the ones dropped, by reason. */
  tunnelEvents = 0;
  tunnelEventsDropped = new Map<string, number>();
}

export function createEdgeState(deps: EdgeDeps) {
  const { config, control, bus, presenceStore } = deps;
  const log = deps.log ?? jsonLogger;
  const verify = makeVerifier({ publicKeys: config.jwtPublicKeys });
  const originAllowed = makeOriginMatcher(config.corsOrigins);
  const limiter = new RateLimiter(config.userRatePerSec, config.userRateBurst);
  const publicIpLimiter = new RateLimiter(config.publicRatePerMin / 60, Math.max(1, config.publicRatePerMin));
  const publicLinkLimiter = new RateLimiter(config.publicLinkRatePerHour / 3600, Math.max(1, Math.min(config.publicLinkRatePerHour, 120)));
  const authFailLimiter = new RateLimiter(config.authFailPerMin / 60, Math.max(1, config.authFailPerMin));
  const tunnelEventLimiter = new RateLimiter(config.tunnelEventRatePerSec, Math.max(1, config.tunnelEventBurst));
  const tunnelEventBytes = new RateLimiter(config.tunnelEventBytesPerSec, Math.max(config.tunnelEventMaxBytes, config.tunnelEventBytesPerSec * 8));
  const metrics = new Metrics();

  const clientsByUser = new Map<string, Set<ClientConn>>();
  const clientsByDevice = new Map<string, Set<ClientConn>>();
  const tunnels = new Map<string, Tunnel>();
  const held = new Map<string, Set<Held>>();
  const wakeStartedAt = new Map<string, number>();
  const wakeGen = new Map<string, number>();
  let wakeSeq = 0;
  const runnerFence = new Map<string, { gen: number; exp: number }>();
  const presence = new Map<string, InstanceState>();
  const revoked = new Map<string, number>();
  const eventDropLoggedAt = new Map<string, number>();
  const counter = new InflightCounter(config.userMaxInflight, config.userMaxStreams);
  const mediaUrlKey = mediaKey(config.edgeSharedSecret);

  const clearWake = (userId: string) => { wakeStartedAt.delete(userId); wakeGen.delete(userId); };
  const nextWakeSeq = () => ++wakeSeq;
  const watched = (userId: string) => clientsByUser.has(userId) || held.has(userId);

  const isRevoked = (deviceId: string) => {
    const exp = revoked.get(deviceId);
    if (exp === undefined) return false;
    if (exp < Date.now()) { revoked.delete(deviceId); return false; }
    return true;
  };

  function closeRunner(t: Tunnel, reason: "revoked" | "superseded") {
    log("info", "runner_tunnel_closed", { userId: t.userId, deviceId: t.deviceId, gen: t.gen, reason });
    t.close(4003, reason);
  }

  function revoke(deviceId: string, until = Date.now() + config.revokedTtlMs) {
    metrics.revocations++;
    revoked.set(deviceId, until);
    for (const userId of new Set([...(clientsByDevice.get(deviceId) ?? [])].map((c) => c.userId))) {
      tunnels.get(userId)?.send({ t: "hands", from: deviceId, frame: { jsonrpc: "2.0", method: "node.revoked", params: {} } });
    }
    for (const c of [...(clientsByDevice.get(deviceId) ?? [])]) {
      try { c.ws.close(4003, "revoked"); } catch { /* ignore */ }
      setTimeout(() => { try { c.ws.terminate(); } catch { /* ignore */ } }, 1000).unref();
    }
    for (const t of [...tunnels.values()]) if (t.deviceId === deviceId && !t.closed) closeRunner(t, "revoked");
    log("info", "device_revoked", { deviceId });
  }

  function runnerGen(userId: string, gen: number) {
    const f = runnerFence.get(userId);
    if (!f || f.gen <= gen) runnerFence.set(userId, { gen, exp: Date.now() + config.revokedTtlMs });
    const t = tunnels.get(userId);
    if (t && !t.closed && t.instanceId.startsWith(RUNNER_PREFIX) && (t.gen ?? -1) < gen) closeRunner(t, "superseded");
  }

  /**
   * Asks control whether these tunnels' instance tokens still count (rotated, revoked, account gone) and closes the ones
   * that don't. A control error keeps them: an outage must not cut every sandbox.
   */
  async function recheckTunnels(userIds?: Iterable<string>) {
    const list = userIds ? [...new Set(userIds)].map((u) => tunnels.get(u)).filter((t): t is Tunnel => !!t) : [...tunnels.values()];
    const live = list.filter((t) => !t.closed && t.tokenHash);
    for (let i = 0; i < live.length; i += 500) {
      const chunk = live.slice(i, i + 500);
      let valid: Set<string>;
      try {
        valid = new Set((await control.tunnelCheck(chunk.map((t) => ({ userId: t.userId, tokenHash: t.tokenHash! })))).valid);
      } catch (e) { log("warn", "tunnel_recheck_failed", { err: (e as Error).message }); return; }
      for (const t of chunk) {
        if (t.closed || valid.has(t.tokenHash!)) continue;
        metrics.tunnelsRevoked++;
        if (t.instanceId.startsWith(RUNNER_PREFIX)) closeRunner(t, "superseded");
        else { log("info", "tunnel_revoked", { userId: t.userId, instanceId: t.instanceId }); t.close(4003, "revoked"); }
      }
    }
  }

  async function syncRevoked() {
    try {
      for (const [deviceId, until] of await bus.revoked(REVOKED_SET)) if (!isRevoked(deviceId)) revoke(deviceId, until);
    } catch (e) { log("warn", "revoked_sync_failed", { err: (e as Error).message }); }
  }

  function sendTo(c: ClientConn, frame: unknown) {
    if (c.ws.readyState !== 1) return;
    if (c.ws.bufferedAmount > MAX_CLIENT_WS_BUFFERED) {
      log("warn", "client_ws_overflow", { userId: c.userId, deviceId: c.deviceId, buffered: c.ws.bufferedAmount });
      try { c.ws.terminate(); } catch { /* ignore */ }
      return;
    }
    c.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  function broadcastRaw(userId: string, raw: string) {
    const s = clientsByUser.get(userId);
    if (!s) return;
    for (const c of s) sendTo(c, raw);
  }

  function broadcast(userId: string, frame: unknown) {
    const s = clientsByUser.get(userId);
    if (!s) return;
    const raw = JSON.stringify(frame);
    for (const c of s) sendTo(c, raw);
  }

  const devicePresence = createDevicePresence({
    prefix: PREFIX,
    store: presenceStore,
    broadcast,
    warn: (msg, fields) => log("warn", msg, fields),
    debounceMs: config.presenceDebounceMs,
  });

  function setPresence(userId: string, state: InstanceState) {
    const prev = presence.get(userId);
    presence.set(userId, state);
    const same = (x: InstanceState) => JSON.stringify(x.status === "running" ? { status: x.status, queue: x.queue ?? null } : x);
    if (prev && same(prev) === same(state)) return;
    broadcast(userId, { ch: "presence", kind: "instance", body: state });
  }

  async function currentPresence(userId: string): Promise<InstanceState> {
    const cached = presence.get(userId);
    if (cached) return cached;
    let state: InstanceState;
    try { state = await control.instance(userId); } catch { state = blankState(tunnels.has(userId) ? "running" : "asleep"); }
    if (tunnels.has(userId) && state.status !== "running") state = { ...state, status: "running" };
    if (!presence.has(userId)) presence.set(userId, state);
    return presence.get(userId)!;
  }

  function dropHeld(userId: string) {
    if (!held.delete(userId) || clientsByUser.has(userId)) return;
    bus.unsubscribe(USER_CHANNEL(userId)).catch(() => {});
    if (!tunnels.has(userId)) presence.delete(userId);
  }

  function heldGone(userId: string) {
    dropHeld(userId);
    clearWake(userId);
    if (!tunnels.has(userId) && !watched(userId)) presence.delete(userId);
  }

  function failHeld(userId: string, code: "timeout" | "wake_failed" | "capacity" | "shutdown", retryAfterSec?: number) {
    clearWake(userId);
    const hs = held.get(userId);
    if (!hs) return;
    dropHeld(userId);
    for (const h of hs) { clearTimeout(h.timer); h.reject(code, retryAfterSec); }
  }

  function startWake(userId: string) {
    if (wakeStartedAt.has(userId)) return;
    const gen = nextWakeSeq();
    wakeGen.set(userId, gen);
    wakeStartedAt.set(userId, Date.now());
    const superseded = () => wakeStartedAt.has(userId) && wakeGen.get(userId) !== gen;
    metrics.wakes++;
    const inLine = !!presence.get(userId)?.queue;
    if (!inLine) setPresence(userId, { ...(presence.get(userId) ?? blankState("waking")), status: "waking" });
    control.wake(userId).then(
      (state) => {
        if (tunnels.has(userId)) return;
        if (superseded()) return;
        if (state.runner === "device" && state.status !== "error") {
          for (const h of held.get(userId) ?? []) h.rearm?.(Math.max(config.wakeHoldMs, config.deviceWakeHoldMs));
        }
        if (state.status === "error") {
          metrics.wakeFailures++;
          setPresence(userId, state);
          failHeld(userId, "wake_failed");
          if (!watched(userId)) presence.delete(userId);
          return;
        }
        if (wakeStartedAt.has(userId) && !inLine) setPresence(userId, { ...state, status: "waking" });
      },
      (e: unknown) => {
        const ce = e as { status?: number; retryAfterSec?: number };
        const capacity = ce.status === 429;
        if (capacity) { metrics.wakesQueued++; log("info", "wake_queued", { userId, retryAfterSec: ce.retryAfterSec ?? null }); }
        else { metrics.wakeFailures++; log("warn", "wake_failed", { userId, err: (e as Error).message }); }
        if (superseded()) return;
        failHeld(userId, capacity ? "capacity" : "wake_failed", ce.retryAfterSec);
        if (presence.get(userId)?.status === "waking") presence.delete(userId);
        if (!watched(userId)) presence.delete(userId);
      },
    );
  }

  const state = {
    config,
    control,
    bus,
    log,
    verify,
    originAllowed,
    limiter,
    publicIpLimiter,
    publicLinkLimiter,
    authFailLimiter,
    tunnelEventLimiter,
    tunnelEventBytes,
    metrics,
    clientsByUser,
    clientsByDevice,
    tunnels,
    held,
    wakeStartedAt,
    wakeGen,
    runnerFence,
    presence,
    revoked,
    eventDropLoggedAt,
    counter,
    inflight: counter.requests,
    mediaUrlKey,
    devicePresence,
    draining: false,
    redisDownSince: null as number | null,
    clearWake,
    watched,
    isRevoked,
    closeRunner,
    revoke,
    runnerGen,
    syncRevoked,
    recheckTunnels,
    sendTo,
    broadcast,
    broadcastRaw,
    setPresence,
    currentPresence,
    dropHeld,
    heldGone,
    failHeld,
    startWake,
    waitForTunnel(userId: string, res: ServerResponse): Promise<Tunnel> {
      if (state.draining) return Promise.reject(Object.assign(new Error("shutdown"), { retryAfterSec: 1 }));
      return new Promise((resolve, reject) => {
        let set = held.get(userId);
        if (!set) {
          set = new Set();
          held.set(userId, set);
          if (!clientsByUser.has(userId)) bus.subscribe(USER_CHANNEL(userId)).catch((e: Error) => log("warn", "subscribe_failed", { err: e.message }));
        }
        const h: Held = {
          resolve: (t) => { cleanup(); resolve(t); },
          reject: (code, retryAfterSec) => { cleanup(); reject(Object.assign(new Error(code), { retryAfterSec })); },
          timer: setTimeout(onHoldTimeout, config.wakeHoldMs),
          rearm: (ms) => { clearTimeout(h.timer); h.timer = setTimeout(onHoldTimeout, ms); },
        };
        function onHoldTimeout() {
          metrics.requestsTimedOut++;
          h.reject("timeout");
          const s = held.get(userId);
          if (!s || s.size === 0) heldGone(userId);
        }
        const onClose = () => {
          h.reject("timeout");
          const s = held.get(userId);
          if (s && s.size === 0) heldGone(userId);
        };
        const cleanup = () => { clearTimeout(h.timer); held.get(userId)?.delete(h); res.off("close", onClose); };
        set.add(h);
        res.on("close", onClose);
        startWake(userId);
      });
    },
    takeInflight(userId: string, res: ServerResponse): boolean {
      return counter.take(userId, res);
    },
    sampleRedis(now = Date.now()) {
      if (!config.redisUrl || bus.ready()) state.redisDownSince = null;
      else state.redisDownSince ??= now;
    },
    countSockets() {
      let n = 0; for (const s of clientsByUser.values()) n += s.size; return n;
    },
    countHeld() {
      let n = 0; for (const s of held.values()) n += s.size; return n;
    },
    metricsText(): string {
      const lat = [...metrics.wakeLatencyMs].sort((a, b) => a - b);
      const q = (x: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(x * lat.length))]! : 0);
      let inflightN = 0; for (const v of counter.requests.values()) inflightN += v;
      const lines: Array<[string, string, number]> = [
        ["edge_client_sockets", "gauge", state.countSockets()],
        ["edge_tunnels", "gauge", tunnels.size],
        ["edge_held_requests", "gauge", state.countHeld()],
        ["edge_inflight_requests", "gauge", inflightN],
        ["edge_inflight_streams", "gauge", counter.total(counter.streams)],
        ["edge_streams_stalled_total", "counter", metrics.streamsStalled],
        ["edge_revoked_devices", "gauge", revoked.size],
        ["edge_requests_total", "counter", metrics.requests],
        ["edge_requests_replayed_total", "counter", metrics.requestsReplayed],
        ["edge_requests_held_total", "counter", metrics.requestsHeld],
        ["edge_requests_hold_timeout_total", "counter", metrics.requestsTimedOut],
        ["edge_requests_cancelled_total", "counter", metrics.cancels],
        ["edge_wakes_total", "counter", metrics.wakes],
        ["edge_wake_failures_total", "counter", metrics.wakeFailures],
        ["edge_wakes_queued_total", "counter", metrics.wakesQueued],
        ["edge_wake_latency_ms_p50", "gauge", q(0.5)],
        ["edge_wake_latency_ms_p95", "gauge", q(0.95)],
        ["edge_wake_latency_ms_count", "counter", metrics.wakeLatencyMs.length],
        ["edge_tunnels_opened_total", "counter", metrics.tunnelsOpened],
        ["edge_tunnels_replaced_total", "counter", metrics.tunnelsReplaced],
        ["edge_tunnels_dead_total", "counter", metrics.tunnelsDead],
        ["edge_tunnels_revoked_total", "counter", metrics.tunnelsRevoked],
        ["edge_sockets_opened_total", "counter", metrics.socketsOpened],
        ["edge_revocations_total", "counter", metrics.revocations],
        ["edge_hands_to_instance_total", "counter", metrics.handsToInstance],
        ["edge_hands_to_device_total", "counter", metrics.handsToDevice],
        ["edge_hands_undeliverable_total", "counter", metrics.handsUndeliverable],
        ["edge_public_link_requests_total", "counter", metrics.publicLinkRequests],
        ["edge_public_link_rejected_total", "counter", metrics.publicLinkRejected],
        ["edge_hands_device_offline_total", "counter", metrics.handsDeviceOffline],
        ["edge_requests_asleep_total", "counter", metrics.requestsAsleep],
        ["edge_tunnel_events_total", "counter", metrics.tunnelEvents],
      ];
      const dropped = [...metrics.tunnelEventsDropped].map(([r, n]) => `edge_tunnel_events_dropped_total{reason="${r}"} ${n}`);
      return lines.map(([n, t, v]) => `# TYPE ${n} ${t}\n${n} ${v}`).join("\n") + "\n"
        + (dropped.length ? `# TYPE edge_tunnel_events_dropped_total counter\n${dropped.join("\n")}\n` : "") + closeCodeMetrics(metrics.socketsClosed);
    },
  };

  return state;
}

export type EdgeState = ReturnType<typeof createEdgeState>;
