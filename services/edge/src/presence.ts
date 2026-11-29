// Device presence (multi-device contract C): which of a user's devices have a live socket on this edge.
// - first socket of a device opens  -> `device.presence {online:true}` to every socket of that user, Redis online key set
// - last socket closed for 5 s      -> `device.presence {online:false}`, key deleted (a reconnect inside 5 s is silent)
// - every seen beat (4 min)         -> keys of connected devices refreshed (TTL 6 min), so a crashed edge's keys expire
// The immediate `device.offline` hands frame to the instance is separate (server.ts) and is not debounced.
import { Redis } from "ioredis";
import { PRESENCE_OFFLINE_DEBOUNCE_MS, PRESENCE_ONLINE_TTL_S, presenceEdgeMarkerKey, presenceOnlineKey, type DevicePresenceEvent } from "@hermes/protocol";

const PIPELINE_CHUNK = 500;

/** Key-value side of presence. Redis in production; absent (or failing) only costs control its exact online state. */
export interface PresenceStore {
  set(key: string, value: string, ttlSec: number): Promise<void>;
  setMany?(entries: Array<[key: string, value: string]>, ttlSec: number): Promise<void>;
  del(key: string): Promise<void>;
  close(): Promise<void>;
}

/** Shares the bus command Redis client when provided (avoiding a 3rd Redis connection per edge replica). */
export class RedisPresenceStore implements PresenceStore {
  private redis: Redis;
  private owned: boolean;
  constructor(urlOrClient: string | Redis) {
    if (typeof urlOrClient === "string") {
      this.redis = new Redis(urlOrClient, { lazyConnect: false, maxRetriesPerRequest: 1, enableOfflineQueue: false });
      this.redis.on("error", (e: Error) => console.error(JSON.stringify({ level: "warn", msg: "redis_presence_error", err: e.message })));
      this.owned = true;
    } else {
      this.redis = urlOrClient;
      this.owned = false;
    }
  }
  async set(key: string, value: string, ttlSec: number) { await this.redis.set(key, value, "EX", ttlSec); }
  async setMany(entries: Array<[key: string, value: string]>, ttlSec: number) {
    for (let i = 0; i < entries.length; i += PIPELINE_CHUNK) {
      const pipe = this.redis.pipeline();
      const end = Math.min(i + PIPELINE_CHUNK, entries.length);
      for (let j = i; j < end; j++) {
        const [k, v] = entries[j]!;
        pipe.set(k, v, "EX", ttlSec);
      }
      const res = await pipe.exec();
      if (res) {
        const err = res.find(([e]) => e != null)?.[0];
        if (err) throw err;
      }
    }
  }
  async del(key: string) { await this.redis.del(key); }
  async close() { if (this.owned) this.redis.disconnect(); }
}

export class MemoryPresenceStore implements PresenceStore {
  keys = new Map<string, string>();
  async set(key: string, value: string) { this.keys.set(key, value); }
  async setMany(entries: Array<[key: string, value: string]>) {
    for (const [k, v] of entries) this.keys.set(k, v);
  }
  async del(key: string) { this.keys.delete(key); }
  async close() { this.keys.clear(); }
}

export interface DevicePresenceDeps {
  prefix: string;
  store?: PresenceStore | null;
  /** Sends a frame to every socket of the user on this edge. */
  broadcast(userId: string, frame: { ch: "events"; kind: "device.presence"; body: DevicePresenceEvent }): void;
  warn(msg: string, fields: Record<string, unknown>): void;
  debounceMs?: number;
  now?: () => number;
}

export function createDevicePresence(deps: DevicePresenceDeps) {
  const debounceMs = deps.debounceMs ?? PRESENCE_OFFLINE_DEBOUNCE_MS;
  const now = deps.now ?? Date.now;
  /** Devices whose last socket closed and whose offline notice is still pending. */
  const leaving = new Map<string, NodeJS.Timeout>();
  /** Devices announced online (and not yet announced offline). */
  const online = new Set<string>();
  const iso = () => new Date(now()).toISOString();
  const store = (what: string, p: Promise<void> | undefined) => { p?.catch((e: Error) => deps.warn("presence_store_failed", { what, err: e.message })); };
  const announce = (userId: string, deviceId: string, on: boolean) =>
    deps.broadcast(userId, { ch: "events", kind: "device.presence", body: { deviceId, online: on, at: iso() } });
  const mark = (deviceId: string) => {
    store("set", deps.store?.set(presenceOnlineKey(deps.prefix, deviceId), iso(), PRESENCE_ONLINE_TTL_S));
  };
  const markEdge = () => { store("marker", deps.store?.set(presenceEdgeMarkerKey(deps.prefix), iso(), PRESENCE_ONLINE_TTL_S)); };
  markEdge();

  return {
    /** The device's first socket opened (call after the socket is in the user's set, so it hears its own notice). */
    opened(userId: string, deviceId: string) {
      const t = leaving.get(deviceId);
      if (t) { clearTimeout(t); leaving.delete(deviceId); }
      mark(deviceId);
      if (online.has(deviceId)) return; // came back inside the debounce: nobody was told it left
      online.add(deviceId);
      announce(userId, deviceId, true);
    },
    /** The device's last socket closed. */
    closed(userId: string, deviceId: string) {
      if (!online.has(deviceId) || leaving.has(deviceId)) return;
      const t = setTimeout(() => {
        leaving.delete(deviceId);
        online.delete(deviceId);
        store("del", deps.store?.del(presenceOnlineKey(deps.prefix, deviceId)));
        announce(userId, deviceId, false);
      }, debounceMs);
      t.unref();
      leaving.set(deviceId, t);
    },
    /** Seen beat: keep the keys of connected devices (and the edge marker) alive in pipelined batches. */
    beat(deviceIds: Iterable<string>) {
      if (!deps.store) return;
      const at = iso();
      if (deps.store.setMany) {
        const entries: Array<[string, string]> = [[presenceEdgeMarkerKey(deps.prefix), at]];
        for (const d of deviceIds) entries.push([presenceOnlineKey(deps.prefix, d), at]);
        store("beat", deps.store.setMany(entries, PRESENCE_ONLINE_TTL_S));
        return;
      }
      store("marker", deps.store.set(presenceEdgeMarkerKey(deps.prefix), at, PRESENCE_ONLINE_TTL_S));
      for (const d of deviceIds) store("set", deps.store.set(presenceOnlineKey(deps.prefix, d), at, PRESENCE_ONLINE_TTL_S));
    },
    isOnline: (deviceId: string) => online.has(deviceId),
    async close() {
      for (const t of leaving.values()) clearTimeout(t);
      leaving.clear();
      await deps.store?.close().catch(() => {});
    },
  };
}
export type DevicePresence = ReturnType<typeof createDevicePresence>;
