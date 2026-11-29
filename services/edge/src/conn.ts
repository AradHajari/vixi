// Per-socket bookkeeping for /v1/connect that is not routing: the connection id and open/close logs (observability),
// close-code counters, the token expiry timer and the in-band `auth` frame that moves it (multi-device contract A).
import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { AuthTokenBody, EDGE_CLOSE } from "@hermes/protocol";
import type { Principal } from "./auth.ts";

/** The parts of a client connection this module owns (server.ts's ClientConn carries them). */
export interface ConnMeta {
  ws: WebSocket; userId: string; deviceId: string;
  /** Short random id of this socket: in the open/close logs and in the client's first presence frame. */
  connId?: string;
  openedAt?: number;
  /** Unix seconds the socket's token expires (null: no expiry claim). */
  exp?: number | null;
  expTimer?: NodeJS.Timeout | null;
}

export const newConnId = () => randomBytes(6).toString("base64url");

type Log = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;

export function logSocketOpen(log: Log, c: ConnMeta, sockets: number) {
  c.connId ??= newConnId();
  c.openedAt ??= Date.now();
  log("info", "client_socket_open", { userId: c.userId, deviceId: c.deviceId, connId: c.connId, deviceSockets: sockets });
}
export function logSocketClose(log: Log, closes: Map<number, number>, c: ConnMeta, code: number, reason: string) {
  closes.set(code, (closes.get(code) ?? 0) + 1);
  log("info", "client_socket_close", {
    userId: c.userId, deviceId: c.deviceId, connId: c.connId ?? null, code, reason: reason.slice(0, 120),
    lifetimeMs: c.openedAt ? Date.now() - c.openedAt : null,
  });
}
/** Prometheus text for the close counters (`edge_sockets_closed_total{code="4004"} 3`). */
export function closeCodeMetrics(closes: Map<number, number>): string {
  const rows = [...closes.entries()].sort((a, b) => a[0] - b[0]).map(([code, n]) => `edge_sockets_closed_total{code="${code}"} ${n}`);
  return rows.length ? `# TYPE edge_sockets_closed_total counter\n${rows.join("\n")}\n` : "";
}

/** (Re)arms the timer that closes the socket (4004) when its token expires. `exp` null/0 = no timer. */
export function armExpiry(c: ConnMeta, exp: number | null) {
  if (c.expTimer) clearTimeout(c.expTimer);
  c.exp = exp;
  c.expTimer = exp ? setTimeout(() => { try { c.ws.close(EDGE_CLOSE.tokenExpired, "token_expired"); } catch { /* closing */ } }, Math.max(0, exp * 1000 - Date.now())) : null;
  c.expTimer?.unref();
}
export function clearExpiry(c: ConnMeta) {
  if (c.expTimer) clearTimeout(c.expTimer);
  c.expTimer = null;
}

/**
 * `{ch:"auth", kind:"token", body:{token}}`: a fresh access token for the same user and device moves the expiry timer.
 * Anything else answers `auth/error` and leaves the old timer in place (the socket still closes 4004 at the old expiry).
 */
export async function handleAuthFrame(
  c: ConnMeta, frame: { kind: string; id?: string; body?: unknown },
  deps: { verify(token: string): Promise<Principal | null>; isRevoked(deviceId: string): boolean; send(frame: unknown): void },
) {
  const id = frame.id ? { id: frame.id } : {};
  const fail = () => deps.send({ ch: "auth", ...id, kind: "error", body: { code: "invalid" } });
  if (frame.kind !== "token") return fail();
  const b = AuthTokenBody.safeParse(frame.body);
  if (!b.success) return fail();
  const p = await deps.verify(b.data.token);
  // Same user and device only: a socket never changes identity. A token without exp cannot extend a socket that has one.
  if (!p || p.userId !== c.userId || p.deviceId !== c.deviceId || deps.isRevoked(c.deviceId)) return fail();
  if (c.ws.readyState !== 1) return;
  if (!p.exp && c.exp) return fail();
  if (p.exp && c.exp && p.exp < c.exp) return deps.send({ ch: "auth", ...id, kind: "ok", body: { exp: c.exp } }); // an older token: keep the later expiry
  armExpiry(c, p.exp);
  deps.send({ ch: "auth", ...id, kind: "ok", body: { exp: p.exp } });
}

/** `{ch:"presence", kind:"foreground"}` body (contract D): `viewing` only counts while in the foreground. */
export function foregroundOf(body: unknown): { foreground: boolean; viewing: string | null } {
  const b = (body && typeof body === "object" ? body : {}) as { foreground?: unknown; viewing?: unknown };
  const foreground = !!b.foreground;
  const viewing = foreground && typeof b.viewing === "string" && b.viewing.length > 0 && b.viewing.length <= 200 ? b.viewing : null;
  return { foreground, viewing };
}
