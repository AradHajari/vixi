// Per-owner concurrency: ordinary requests and long-lived event streams are counted apart, so many open clients (each
// holding an SSE stream) cannot use up the request cap and turn ordinary calls into 429s.
import type { ServerResponse } from "node:http";

export class InflightCounter {
  /** Ordinary in-flight requests per user (held + forwarded), including streams that found no stream slot. */
  readonly requests = new Map<string, number>();
  /** Long-lived event streams per user. */
  readonly streams = new Map<string, number>();
  private asStream = new WeakSet<ServerResponse>();
  constructor(private maxRequests: number, private maxStreams: number) {}

  private static dec(m: Map<string, number>, userId: string) {
    const n = (m.get(userId) ?? 1) - 1;
    if (n <= 0) m.delete(userId); else m.set(userId, n);
  }

  /** Takes a request slot until the response closes; false when the user is at the cap. */
  take(userId: string, res: ServerResponse): boolean {
    const n = this.requests.get(userId) ?? 0;
    if (n >= this.maxRequests) return false;
    this.requests.set(userId, n + 1);
    res.once("close", () => InflightCounter.dec(this.asStream.has(res) ? this.streams : this.requests, userId));
    return true;
  }

  /**
   * The response turned out to be an event stream: move its slot to the stream bucket. With the stream bucket full it
   * simply keeps its request slot (the request already reached the instance; refusing it now would lose work).
   */
  markStream(userId: string, res: ServerResponse) {
    if (this.asStream.has(res) || res.destroyed) return;
    const s = this.streams.get(userId) ?? 0;
    if (s >= this.maxStreams) return;
    this.asStream.add(res);
    this.streams.set(userId, s + 1);
    InflightCounter.dec(this.requests, userId);
  }

  total(m: Map<string, number>) { let n = 0; for (const v of m.values()) n += v; return n; }
}
