// Pub/sub used for control → edge pushes. Redis in production, in-memory in tests.
import { Redis } from "ioredis";

export type BusHandler = (channel: string, message: string) => void;

export interface Bus {
  subscribe(channel: string): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  onMessage(h: BusHandler): void;
  /** Publishes on the shared bus (every edge subscribed to `channel` gets it, this one included); resolves to the receiver count. */
  publish(channel: string, message: string): number | Promise<number>;
  ready(): boolean;
  /** Revoked device ids control keeps in the sorted set `key` (score = forget-after, ms) that are still current. */
  revoked(key: string, now?: number): Promise<Array<[deviceId: string, untilMs: number]>>;
  close(): Promise<void>;
}

export class RedisBus implements Bus {
  private sub: Redis;
  private handlers: BusHandler[] = [];
  /** A subscribed connection can't run commands: reads & presence share this command connection. */
  readonly cmd: Redis;
  constructor(url: string) {
    this.sub = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: null, enableAutoPipelining: true });
    this.cmd = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
    this.cmd.on("error", () => { /* reported by the subscriber connection */ });
    this.sub.on("message", (ch: string, msg: string) => { for (const h of this.handlers) h(ch, msg); });
    this.sub.on("error", (e: Error) => console.error(JSON.stringify({ level: "warn", msg: "redis_error", err: e.message })));
  }
  async subscribe(channel: string) { await this.sub.subscribe(channel); }
  async unsubscribe(channel: string) { await this.sub.unsubscribe(channel); }
  onMessage(h: BusHandler) { this.handlers.push(h); }
  async publish(channel: string, message: string) { return this.cmd.publish(channel, message); }
  ready() { return this.sub.status === "ready"; }
  async revoked(key: string, now = Date.now()) {
    const flat = await this.cmd.zrangebyscore(key, now, "+inf", "WITHSCORES");
    const out: Array<[string, number]> = [];
    for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i]!, Number(flat[i + 1])]);
    return out;
  }
  async close() { this.sub.disconnect(); this.cmd.disconnect(); }
}

export class MemoryBus implements Bus {
  private subs = new Set<string>();
  private handlers: BusHandler[] = [];
  async subscribe(channel: string) { this.subs.add(channel); }
  async unsubscribe(channel: string) { this.subs.delete(channel); }
  onMessage(h: BusHandler) { this.handlers.push(h); }
  ready() { return true; }
  /** Test/dev stand-in for control's Redis set: deviceId → forget-after (ms). */
  revokedSet = new Map<string, number>();
  async revoked(_key: string, now = Date.now()) { return [...this.revokedSet].filter(([, until]) => until >= now); }
  async close() { this.subs.clear(); }
  /** Test/dev helper: deliver a message as if published on Redis. */
  publish(channel: string, message: string): number {
    if (!this.subs.has(channel)) return 0;
    for (const h of this.handlers) h(channel, message);
    return 1;
  }
  subscribed(channel: string) { return this.subs.has(channel); }
}
