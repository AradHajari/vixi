// Edge configuration, read from env. Secrets are never logged.
import { EDGE_SOCKET_MSG_PER_SEC } from "@hermes/protocol";

export interface EdgeConfig {
  port: number;
  host: string;
  /** Control's Ed25519 public keys for access tokens (JWT_PUBLIC_KEYS, comma separated base64 SPKI). */
  jwtPublicKeys: string[];
  controlUrl: string;
  edgeSharedSecret: string;
  redisUrl: string | null;
  corsOrigins: string[];
  wakeHoldMs: number;
  /** How long a request is held for an account whose runner is a computer that is reconnecting (restart, network change). */
  deviceWakeHoldMs: number;
  /** Max time to wait for the instance's response headers once forwarded. */
  responseTimeoutMs: number;
  bodyLimitBytes: number;
  /** Total request-body bytes buffered across all in-flight requests. */
  bodyBudgetBytes: number;
  /** Request-body bytes one user may have buffered at once (so one account's uploads can't take the whole budget). */
  bodyUserBudgetBytes: number;
  /** A request body that sends nothing for this long gets 408 and is dropped (requestTimeout is 0 for SSE responses). */
  bodyIdleMs: number;
  /** A request body must have arrived in full this long after the headers (slow trickles are cut). */
  bodyDeadlineMs: number;
  /** On SIGTERM: how long in-flight /u requests may finish before every connection is closed. */
  drainMs: number;
  /** Per-user in-flight (held + forwarded) request cap. */
  userMaxInflight: number;
  /** Per-user cap on long-lived event streams (SSE), counted apart from userMaxInflight. */
  userMaxStreams: number;
  /** Per-user token bucket: sustained requests/second and burst. */
  userRatePerSec: number;
  userRateBurst: number;
  /** Max client WS frames per second per socket. */
  socketMsgPerSec: number;
  tunnelPingMs: number;
  /** Every live tunnel's token is re-checked with control this often (a revocation whose pub/sub message was missed). */
  tunnelRecheckMs: number;
  /** A tunnel with no traffic for this long is considered dead. */
  tunnelDeadMs: number;
  /** Close a response stream when the client is this far behind (bytes). */
  streamBufferLimit: number;
  /** Cancel a response stream whose client is backed up and took no bytes for this long. */
  streamStallMs: number;
  /** A device's last socket must stay closed this long before it is announced offline (contract C: 5 s). */
  presenceDebounceMs: number;
  /** How long a revoked device id is remembered (must exceed the access token TTL). */
  revokedTtlMs: number;
  /** Live client sockets one user / one device may hold (a browser's tabs share one device); 0 = no cap. */
  maxSocketsPerUser: number;
  maxSocketsPerDevice: number;
  /** Failed `/v1/connect`, `/v1/tunnel` and `/u/*` credentials one IP may present per minute before it gets 429; 0 = no limit. */
  authFailPerMin: number;
  controlTimeoutMs: number;
  /** Public file links (`/s/<token>`, docs/FILES.md §6): requests per minute per client IP, and per hour per link. */
  publicRatePerMin: number;
  publicLinkRatePerHour: number;
  /** Instance `{t:"event"}` frames (SWARM.md §14.2): the largest frame accepted (bytes), and per-user token buckets for
   * frames/second (sustained, burst) and bytes/second (burst = 8 s worth), so a runaway instance can't flood screens. */
  tunnelEventMaxBytes: number;
  tunnelEventRatePerSec: number;
  tunnelEventBurst: number;
  tunnelEventBytesPerSec: number;
}

/** Installed apps' webview origins (Capacitor, Tauri); always allowed, auth is a bearer token. */
export const NATIVE_APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
/**
 * Fallback when CORS_ORIGINS is unset: no web origin at all (the deploy specs always set the list per environment). A
 * forgotten variable must fail closed, not let every *.vixi.example page call the edge with credentials.
 */
export const DEFAULT_CORS = [...NATIVE_APP_ORIGINS];
/** Local development only (NODE_ENV=development): any localhost port. */
const DEV_CORS = ["http://localhost:*"];

function num(env: NodeJS.ProcessEnv, k: string, d: number): number {
  const v = env[k];
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`invalid ${k}`);
  return n;
}

function jwtKeys(env: NodeJS.ProcessEnv): Pick<EdgeConfig, "jwtPublicKeys"> {
  const jwtPublicKeys = (env.JWT_PUBLIC_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!jwtPublicKeys.length) throw new Error("missing env JWT_PUBLIC_KEYS");
  return { jwtPublicKeys };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): EdgeConfig {
  const required = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`missing env ${k}`);
    return v;
  };
  return {
    port: num(env, "PORT", 8080),
    host: env.HOST || "0.0.0.0",
    ...jwtKeys(env),
    controlUrl: required("CONTROL_URL").replace(/\/+$/, ""),
    edgeSharedSecret: required("EDGE_SHARED_SECRET"),
    redisUrl: env.REDIS_URL || null,
    corsOrigins: env.CORS_ORIGINS ? [...env.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean), ...NATIVE_APP_ORIGINS] : env.NODE_ENV === "development" ? [...DEV_CORS, ...DEFAULT_CORS] : DEFAULT_CORS,
    wakeHoldMs: num(env, "WAKE_HOLD_MS", 45_000),
    deviceWakeHoldMs: num(env, "DEVICE_WAKE_HOLD_MS", 90_000),
    responseTimeoutMs: num(env, "RESPONSE_TIMEOUT_MS", 120_000),
    bodyLimitBytes: num(env, "BODY_LIMIT_BYTES", 10 * 1024 * 1024),
    bodyBudgetBytes: num(env, "BODY_BUDGET_BYTES", 160 * 1024 * 1024),
    bodyUserBudgetBytes: num(env, "BODY_USER_BUDGET_BYTES", 2 * num(env, "BODY_LIMIT_BYTES", 10 * 1024 * 1024)),
    bodyIdleMs: num(env, "BODY_IDLE_MS", 20_000),
    bodyDeadlineMs: num(env, "BODY_DEADLINE_MS", 300_000),
    drainMs: num(env, "DRAIN_MS", 8_000),
    userMaxInflight: num(env, "USER_MAX_INFLIGHT", 64),
    userMaxStreams: num(env, "USER_MAX_STREAMS", 32),
    userRatePerSec: num(env, "USER_RATE_PER_SEC", 30),
    userRateBurst: num(env, "USER_RATE_BURST", 120),
    socketMsgPerSec: num(env, "SOCKET_MSG_PER_SEC", EDGE_SOCKET_MSG_PER_SEC),
    tunnelPingMs: num(env, "TUNNEL_PING_MS", 15_000),
    tunnelDeadMs: num(env, "TUNNEL_DEAD_MS", 45_000),
    tunnelRecheckMs: num(env, "TUNNEL_RECHECK_MS", 5 * 60_000),
    streamBufferLimit: num(env, "STREAM_BUFFER_LIMIT", 16 * 1024 * 1024),
    revokedTtlMs: num(env, "REVOKED_TTL_MS", 60 * 60_000),
    maxSocketsPerUser: num(env, "MAX_SOCKETS_PER_USER", 50),
    maxSocketsPerDevice: num(env, "MAX_SOCKETS_PER_DEVICE", 20),
    authFailPerMin: num(env, "AUTH_FAIL_PER_MIN", 60),
    streamStallMs: num(env, "STREAM_STALL_MS", 10_000),
    presenceDebounceMs: num(env, "PRESENCE_DEBOUNCE_MS", 5_000),
    controlTimeoutMs: num(env, "CONTROL_TIMEOUT_MS", 5_000),
    publicRatePerMin: num(env, "PUBLIC_LINK_RATE_PER_MIN", 60),
    publicLinkRatePerHour: num(env, "PUBLIC_LINK_RATE_PER_HOUR", 600),
    tunnelEventMaxBytes: num(env, "TUNNEL_EVENT_MAX_BYTES", 32 * 1024),
    tunnelEventRatePerSec: num(env, "TUNNEL_EVENT_RATE_PER_SEC", 50),
    tunnelEventBurst: num(env, "TUNNEL_EVENT_BURST", 300),
    tunnelEventBytesPerSec: num(env, "TUNNEL_EVENT_BYTES_PER_SEC", 128 * 1024),
  };
}
