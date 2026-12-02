// Redis fan-out to the edge: user events, presence and device revocations (docs/API.md).
import type { Redis } from "ioredis";
import type { ControlEventKind } from "@hermes/protocol";

/** Per-environment prefix: staging and production share one Redis server and pub/sub is server-wide. */
export const CHANNEL_PREFIX = process.env.REDIS_CHANNEL_PREFIX || "hermes";
export const REVOCATIONS_CHANNEL = `${CHANNEL_PREFIX}:revocations`;
export const INSTANCE_REFRESH_CHANNEL = `${CHANNEL_PREFIX}:instance-refresh`;
/** Sorted set of revoked device ids (score = when the entry can be forgotten, ms): an edge that starts or reconnects loads it. */
export const REVOKED_SET = `${CHANNEL_PREFIX}:revoked-devices`;
/** Longer than the access-token lifetime (15 min): after it, a revoked device has no token the edge would accept anyway. */
export const REVOKED_TTL_MS = 60 * 60_000;
export const userChannel = (userId: string) => `${CHANNEL_PREFIX}:user:${userId}`;

export class Events {
  constructor(private redis: Redis, private log?: { warn: (o: object, m: string) => void }) {}

  /**
   * Returns how many subscribers (edges holding a socket for this user) received it; 0 on failure. Not "people who saw
   * it": a computer's own socket keeps an edge subscribed. For that, see attentiveDevices (services/device-presence.ts).
   */
  private async pub(channel: string, msg: string): Promise<number> {
    try { return await this.redis.publish(channel, msg); } catch (err) { this.log?.warn({ err: String(err), channel }, "redis publish failed"); return 0; }
  }

  /** `{ch:"events", kind, body}` on `hermes:user:<id>`. */
  /** Kinds: ACCOUNT_EVENT_KINDS in packages/protocol/src/realtime.ts (the edge itself sends `device.presence`). */
  event(userId: string, kind: ControlEventKind, body: unknown) {
    return this.pub(userChannel(userId), JSON.stringify({ ch: "events", kind, body }));
  }

  /** Pipelined batch publish of multiple events to `hermes:user:<id>` in one Redis round-trip; returns max subscribers reached. */
  async eventBatch(userId: string, items: Array<{ kind: ControlEventKind; body: unknown }>): Promise<number> {
    if (!items.length) return 0;
    if (items.length === 1) return this.event(userId, items[0]!.kind, items[0]!.body);
    const channel = userChannel(userId);
    try {
      const pipe = this.redis.pipeline();
      for (const it of items) pipe.publish(channel, JSON.stringify({ ch: "events", kind: it.kind, body: it.body }));
      const results = await pipe.exec();
      let max = 0;
      for (const res of results ?? []) {
        if (!res[0] && typeof res[1] === "number" && res[1] > max) max = res[1];
      }
      return max;
    } catch (err) {
      this.log?.warn({ err: String(err), channel }, "redis pipeline publish failed");
      return 0;
    }
  }

  /** `{ch:"presence", kind:"instance", body:InstanceState}`. */
  presence(userId: string, body: unknown) {
    return this.pub(userChannel(userId), JSON.stringify({ ch: "presence", kind: "instance", body }));
  }

  /**
   * Pub/sub is fire-and-forget and an edge that was reconnecting misses it, so a revocation is published again after 2 s
   * and 10 s (the edge treats repeats as no-ops), and kept in REVOKED_SET, which every edge re-reads on start and every 30 s.
   */
  async revokeDevice(deviceId: string) {
    return this.revokeDevices([deviceId]);
  }

  /** Pipelined multi-device revocation write to REVOKED_SET + pub/sub broadcast (BE-17). */
  async revokeDevices(deviceIds: string[]) {
    if (!deviceIds.length) return 0;
    const now = Date.now();
    const exp = now + REVOKED_TTL_MS;
    try {
      const multi = this.redis.multi();
      for (const id of deviceIds) multi.zadd(REVOKED_SET, exp, id);
      multi.zremrangebyscore(REVOKED_SET, 0, now).pexpire(REVOKED_SET, REVOKED_TTL_MS);
      await multi.exec();
    } catch (err) { this.log?.warn({ err: String(err) }, "redis revoked-set write failed"); }
    const publishAll = async (): Promise<number> => {
      if (deviceIds.length === 1) return this.pub(REVOCATIONS_CHANNEL, `revoke:${deviceIds[0]}`);
      try {
        const pipe = this.redis.pipeline();
        for (const id of deviceIds) pipe.publish(REVOCATIONS_CHANNEL, `revoke:${id}`);
        const res = await pipe.exec();
        let max = 0;
        for (const r of res ?? []) if (!r[0] && typeof r[1] === "number" && r[1] > max) max = r[1];
        return max;
      } catch (err) {
        this.log?.warn({ err: String(err), channel: REVOCATIONS_CHANNEL }, "redis revoke batch publish failed");
        return 0;
      }
    };
    const n = await publishAll();
    for (const ms of [2000, 10_000]) setTimeout(() => { void publishAll(); }, ms).unref();
    return n;
  }

  /**
   * `runner:<userId>:<gen>` on the revocations channel: `gen` is the instance's newest runner gen, so an edge drops this
   * user's runner tunnels whose gen is lower (a computer that was taken over, released or revoked). Repeated like a
   * revocation; repeats are no-ops.
   */
  async runnerKick(userId: string, gen: number) {
    const msg = `runner:${userId}:${gen}`;
    const n = await this.pub(REVOCATIONS_CHANNEL, msg);
    for (const ms of [2000, 10_000]) setTimeout(() => { void this.pub(REVOCATIONS_CHANNEL, msg); }, ms).unref();
    return n;
  }

  /**
   * `tunnels:<userId>`: the edge holding this person's tunnel asks control whether its instance token still counts
   * (POST /internal/edge/tunnel-check) and drops it if not. Repeated like a revocation; the edge also re-checks every tunnel
   * every few minutes.
   */
  async tunnelRecheck(userId: string) {
    const msg = `tunnels:${userId}`;
    const n = await this.pub(REVOCATIONS_CHANNEL, msg);
    for (const ms of [2000, 10_000]) setTimeout(() => { void this.pub(REVOCATIONS_CHANNEL, msg); }, ms).unref();
    return n;
  }

  /**
   * Tell a running instance to re-read its org context (`work`) or plan (`settings`) now. Published again after 2 s and
   * 10 s like a revocation; repeats are no-ops for the instance.
   */
  async instanceRefresh(userId: string, what: "work" | "settings") {
    const msg = `${what}:${userId}`;
    const n = await this.pub(INSTANCE_REFRESH_CHANNEL, msg);
    for (const ms of [2000, 10_000]) setTimeout(() => { void this.pub(INSTANCE_REFRESH_CHANNEL, msg); }, ms).unref();
    return n;
  }
}
