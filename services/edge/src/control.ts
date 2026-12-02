// Client for the control plane's internal edge endpoints (`Authorization: Edge <EDGE_SHARED_SECRET>`).
import type { InstanceState } from "@hermes/protocol";

export class ControlError extends Error {
  /** `retryAfterSec`: control's own estimate (a capacity 429 carries the queue ETA). `body` is control's parsed JSON error
   * (`{error:{code,message,details?}}`) when it sent one. */
  constructor(public status: number, message: string, public retryAfterSec?: number, public body?: unknown) { super(message); }
}

/** A live public file link (docs/FILES.md §6). */
export interface FileLinkTarget { linkId: string; userId: string; fileId: string; mime: string; name: string; pageUrl: string }

export interface Control {
  /** A computer's runner tunnel also carries its deviceId and claim generation (`gen`, control's runnerGen). */
  tunnelAuth(token: string): Promise<{ userId: string; instanceId: string; deviceId?: string; gen?: number }>;
  wake(userId: string): Promise<InstanceState>;
  /** `viewing` (contract D): the chat on screen, null = none; omitted (the seen beat) leaves control's state alone. */
  seen(userId: string, deviceId: string, foreground: boolean, viewing?: string | null): Promise<void>;
  instance(userId: string): Promise<InstanceState>;
  tunnel(userId: string, instanceId: string, connected: boolean): Promise<InstanceState | null>;
  /** The token hashes (of those given) control still accepts for a tunnel. */
  tunnelCheck(tunnels: Array<{ userId: string; tokenHash: string }>): Promise<{ valid: string[] }>;
  /** 404/410 throw a ControlError whose body carries `error.code` and `error.details.pageUrl`. */
  fileLink(token: string, count: boolean): Promise<FileLinkTarget>;
}

export function makeControl(baseUrl: string, secret: string, timeoutMs: number): Control {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(baseUrl + path, {
      method,
      headers: { authorization: `Edge ${secret}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let body: unknown;
      try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
      const ra = Number(res.headers.get("retry-after"));
      throw new ControlError(res.status, `control ${method} ${path} -> ${res.status}`, Number.isFinite(ra) && ra > 0 ? ra : undefined, body);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }
  return {
    tunnelAuth: (token) => call("POST", "/internal/edge/tunnel-auth", { token }),
    wake: (userId) => call("POST", "/internal/edge/wake", { userId }),
    seen: (userId, deviceId, foreground, viewing) => call("POST", "/internal/edge/seen", { userId, deviceId, foreground, ...(viewing !== undefined ? { viewing } : {}) }),
    instance: (userId) => call("GET", `/internal/edge/instance/${encodeURIComponent(userId)}`),
    tunnel: (userId, instanceId, connected) => call("POST", "/internal/edge/tunnel", { userId, instanceId, connected }),
    tunnelCheck: (tunnels) => call("POST", "/internal/edge/tunnel-check", { tunnels }),
    fileLink: (token, count) => call("POST", "/internal/edge/file-link", { token, count }),
  };
}
