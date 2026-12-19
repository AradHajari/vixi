import { ApiError } from "./api-error";

/**
 * A fixed-window counter per key, in this process's memory (one accounts-web process). Used for the
 * anonymous endpoints (Telegram pairings, usage stats): a restart resets it, which is acceptable for
 * abuse control and keeps those endpoints off the database's write path.
 */
const windows = new Map<string, { start: number; count: number }>();

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): void {
  const w = windows.get(key);
  if (!w || now - w.start >= windowMs) {
    if (windows.size > 50_000) windows.clear();
    windows.set(key, { start: now, count: 1 });
    return;
  }
  w.count += 1;
  if (w.count > limit) {
    const retry = Math.max(1, Math.ceil((w.start + windowMs - now) / 1000));
    throw new ApiError(429, "rate_limited", "Too many requests. Try again shortly.", { "Retry-After": String(retry) });
  }
}

/** The client address Traefik forwarded (it replaces untrusted X-Forwarded-For, so the last entry is the peer). */
export function clientAddress(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  return xff?.split(",").at(-1)?.trim() || "unknown";
}

/** Test hook. */
export function resetRateLimits(): void {
  windows.clear();
}
