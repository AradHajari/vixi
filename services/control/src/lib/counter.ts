// Fixed-window counters in Redis (rate limits, attempt caps).
import type { Redis } from "ioredis";

/**
 * Atomic attempt counter: INCR and EXPIRE … NX run in one MULTI, so concurrent callers each get a distinct count, none
 * can slip past a cap between a read and a write, and the key always ends up with a TTL: the first increment (or any
 * that finds a key with no expiry) starts the window. A separate INCR then EXPIRE left a key without a TTL when the
 * process died in between: a counter that never reset, so that person stayed rate limited for good. EXPIRE NX needs
 * Redis 7 (staging/prod run 7.4, dev 7).
 * Throws when Redis is unreachable: callers that guard a password or code check must not carry on without the count.
 */
export async function bumpCounter(redis: Redis, key: string, windowSec: number): Promise<number> {
  const r = await redis.multi().incr(key).expire(key, windowSec, "NX").exec();
  if (!r || r[0]?.[0] || r[1]?.[0]) throw r?.[0]?.[0] ?? r?.[1]?.[0] ?? new Error("redis counter failed");
  return Number(r[0]![1]);
}
