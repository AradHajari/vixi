/**
 * Replays of one tool call. The agent retries an execute once after a 502/503/504 (and a short 429)
 * with the same `x-idempotency-key`; a provider timeout may still have sent the email. The first
 * answer for a key is kept for a while and every retry gets it, and a retry that arrives while the
 * first attempt runs waits for it. Per process: the accounts service runs as one.
 */

const TTL_MS = 10 * 60_000;
const MAX_ENTRIES = 5_000;

interface Saved {
  status: number;
  body: string;
  at: number;
}

const entries = new Map<string, Promise<Saved>>();

/** Drop the oldest keys past the cap (a Map iterates in insertion order). */
function trim(): void {
  for (const key of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) return;
    entries.delete(key);
  }
}

const KEY = /^[A-Za-z0-9._:-]{8,128}$/;

/** Run `fn` once per `(userId, key)`; with no usable key, every request runs. */
export async function once(userId: string, key: string | null, fn: () => Promise<Response>): Promise<Response> {
  if (!key || !KEY.test(key)) return fn();
  const id = `${userId}:${key}`;
  const now = Date.now();
  const existing = entries.get(id);
  if (existing) {
    const saved = await existing;
    if (now - saved.at < TTL_MS) return new Response(saved.body, { status: saved.status, headers: { "content-type": "application/json", "idempotent-replay": "true" } });
    entries.delete(id);
  }
  const running = (async (): Promise<Saved> => {
    const res = await fn();
    return { status: res.status, body: await res.text(), at: Date.now() };
  })();
  entries.set(id, running);
  trim();
  try {
    const saved = await running;
    return new Response(saved.body, { status: saved.status, headers: { "content-type": "application/json" } });
  } catch (err) {
    entries.delete(id);
    throw err;
  }
}

/** Test hook. */
export function clearIdempotencyForTests(): void {
  entries.clear();
}
