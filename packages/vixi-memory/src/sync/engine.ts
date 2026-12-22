/**
 * Encrypted op-log sync. Each device appends only its own ops, as sealed segments under
 * `ops/<deviceId>/<firstSeq>-<lastSeq>.jsonl.zst.enc`, so any dumb blob store works with no
 * write conflicts. Merging is the core's HLC fold.
 */
import { ERASED_TEXT, type Op } from "../core/ops.ts";
import type { MemoryStore } from "../core/store.ts";
import type { MemoryPaths } from "../core/paths.ts";
import { loadSyncConfig } from "./config.ts";
import { ensureKey, keyId, open, readKey, seal, SyncKeyError } from "./crypto.ts";
import { createTransport } from "./transports.ts";
import type {
  MemorySyncConfig,
  MemorySyncDevice,
  MemorySyncStatus,
  SyncObjectInfo,
  SyncTransport,
} from "./types.ts";

export const SEGMENT_MAX_OPS = 500;
const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_DEBOUNCE_MS = 2_000;
const META_EPOCH = "sync_epoch";
const META_PUSHED = "sync_pushed_seq";
const META_FORGETS = "sync_forgets";

export const MISSING_KEY_MESSAGE =
  "This device doesn't have the memory key yet. Run `memory sync key` on a device that syncs, then `memory sync join <key>` here.";
const KEY_MISMATCH_MESSAGE =
  "Another device seals with a different memory key. Run `memory sync join <key>` with the key from `memory sync key` on that device.";

/** The other side is asleep or unreachable: not an error, just nothing to sync right now. */
export class SyncOfflineError extends Error {}

const SEGMENT = /^ops\/([A-Za-z0-9_.-]+)\/(\d{12})-(\d{12})\.jsonl\.zst\.enc$/;
const DEVICE_FILE = /^devices\/([A-Za-z0-9_.-]+)\.json\.enc$/;

interface Segment {
  readonly key: string;
  readonly deviceId: string;
  readonly first: number;
  readonly last: number;
}

const pad = (seq: number) => String(seq).padStart(12, "0");
export const segmentKey = (deviceId: string, first: number, last: number) =>
  `ops/${deviceId}/${pad(first)}-${pad(last)}.jsonl.zst.enc`;
const deviceKey = (deviceId: string) => `devices/${deviceId}.json.enc`;

/** The only object names sync ever reads or writes. */
export const isSyncObjectKey = (key: string) => SEGMENT.test(key) || DEVICE_FILE.test(key);

const parseSegment = (key: string): Segment | null => {
  const match = SEGMENT.exec(key);
  if (!match) return null;
  const first = Number(match[2]);
  const last = Number(match[3]);
  return first >= 1 && last >= first ? { key, deviceId: match[1]!, first, last } : null;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const encodeOps = (ops: ReadonlyArray<Op>) =>
  new TextEncoder().encode(
    ops
      .map((op) =>
        JSON.stringify({
          hlc: op.hlc,
          deviceId: op.deviceId,
          seq: op.seq,
          type: op.type,
          payload: op.payload,
        }),
      )
      .join("\n"),
  );

/** Authenticated data from our own key, but still checked so one bad writer cannot poison the log. */
const decodeOps = (plain: Uint8Array, segment: Segment): ReadonlyArray<Op> => {
  const ops: Array<Op> = [];
  for (const line of new TextDecoder().decode(plain).split("\n")) {
    if (line.trim() === "") continue;
    const raw = JSON.parse(line) as Record<string, unknown>;
    const valid =
      typeof raw.hlc === "string" &&
      raw.hlc.endsWith(`-${segment.deviceId}`) &&
      raw.deviceId === segment.deviceId &&
      typeof raw.seq === "number" &&
      Number.isInteger(raw.seq) &&
      raw.seq >= segment.first &&
      raw.seq <= segment.last &&
      typeof raw.type === "string" &&
      typeof raw.payload === "object" &&
      raw.payload !== null;
    if (!valid) throw new Error(`malformed op in ${segment.key}`);
    ops.push(raw as unknown as Op);
  }
  return ops;
};

interface DeviceRecord extends MemorySyncDevice {
  readonly headSeq: number;
}

export interface SyncEngineOptions {
  readonly store: MemoryStore;
  readonly paths: MemoryPaths;
  /** Omitted: read from env/config.json. Null: sync disabled. */
  readonly config?: MemorySyncConfig | null | undefined;
  /** A host-provided transport (e.g. a device link); wins over `config`. */
  readonly transport?: SyncTransport | undefined;
  readonly deviceName?: string | undefined;
  readonly intervalMs?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly onRemoteOps?: (() => void) | undefined;
  /** Namespaces this engine's progress so engines over different transports can share a store. */
  readonly stateKey?: string | undefined;
  /** Never creates the vault key: a device without one reports that instead of forking the vault. */
  readonly requireKey?: boolean | undefined;
  /** Runs wait for this, e.g. the engine this one replaces finishing its last run. */
  readonly after?: Promise<unknown> | undefined;
}

export class SyncEngine {
  readonly #store: MemoryStore;
  readonly #paths: MemoryPaths;
  readonly #options: SyncEngineOptions;
  readonly #transport: SyncTransport | null;
  #interval: ReturnType<typeof setInterval> | null = null;
  #debounce: ReturnType<typeof setTimeout> | null = null;
  #tail: Promise<void>;
  #queued: Promise<void> | null = null;
  #syncing = false;
  #stopped = false;
  #announced = false;
  #lastSyncedAt: number | null = null;
  #lastError: string | null = null;
  #offline = false;
  readonly #devices = new Map<string, { info: SyncObjectInfo; record: DeviceRecord }>();

  private constructor(options: SyncEngineOptions, transport: SyncTransport | null, error?: string) {
    this.#store = options.store;
    this.#paths = options.paths;
    this.#options = options;
    this.#transport = transport;
    this.#lastError = error ?? null;
    this.#tail = (options.after ?? Promise.resolve()).then(
      () => {},
      () => {},
    );
  }

  /** Never throws and never blocks: the first pull+push runs in the background. */
  static start(options: SyncEngineOptions): SyncEngine {
    let transport: SyncTransport | null = options.transport ?? null;
    let error: string | undefined;
    if (!transport) {
      try {
        const config =
          options.config === undefined ? loadSyncConfig(options.paths) : options.config;
        transport = config ? createTransport(config) : null;
      } catch (cause) {
        error = `Sync config: ${message(cause)}`;
      }
    }
    const engine = new SyncEngine(options, transport, error);
    if (transport) {
      engine.#interval = setInterval(
        () => void engine.syncNow(),
        options.intervalMs ?? DEFAULT_INTERVAL_MS,
      );
      engine.#interval.unref?.();
      void engine.syncNow();
    }
    return engine;
  }

  /** The last run found the other side unreachable. */
  get offline(): boolean {
    return this.#offline;
  }

  status(): MemorySyncStatus {
    const self = this.#store.deviceId;
    const devices = new Map<string, MemorySyncDevice>();
    for (const [id, { record }] of this.#devices) {
      devices.set(id, { deviceId: id, name: record.name, lastSeenAt: record.lastSeenAt });
    }
    devices.set(self, {
      deviceId: self,
      name: this.#options.deviceName ?? devices.get(self)?.name ?? null,
      lastSeenAt: this.#lastSyncedAt ?? devices.get(self)?.lastSeenAt ?? null,
    });
    return {
      enabled: this.#transport !== null && !this.#dormant(),
      transport: this.#transport?.kind ?? null,
      target: this.#transport?.label ?? null,
      deviceId: self,
      devices: [...devices.values()].sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1)),
      lastSyncedAt: this.#lastSyncedAt,
      lastError: this.#lastError,
      pendingOps: this.#transport ? this.#pendingOps() : 0,
      syncing: this.#syncing,
    };
  }

  /** Runs are serialized; calls made while one is waiting share it. */
  syncNow(): Promise<MemorySyncStatus> {
    if (!this.#transport || this.#stopped) return Promise.resolve(this.status());
    if (!this.#queued) {
      const run = this.#tail.then(() => {
        this.#queued = null;
        return this.#stopped ? undefined : this.#run();
      });
      this.#queued = run;
      this.#tail = run;
    }
    return this.#queued.then(() => this.status());
  }

  notifyLocalWrite(): void {
    if (!this.#transport || this.#stopped) return;
    if (this.#debounce) clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => {
      this.#debounce = null;
      void this.syncNow();
    }, this.#options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.#debounce.unref?.();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#interval) clearInterval(this.#interval);
    if (this.#debounce) clearTimeout(this.#debounce);
    this.#interval = null;
    this.#debounce = null;
    await this.#tail;
  }

  #metaKey(key: string) {
    return this.#options.stateKey ? `${key}:${this.#options.stateKey}` : key;
  }

  #meta(key: string): string | null {
    const value = this.#store.db
      .prepare("SELECT value FROM kv_meta WHERE key = ?")
      .get(this.#metaKey(key))?.value;
    return value === undefined || value === null ? null : String(value);
  }

  #setMeta(key: string, value: string) {
    this.#store.db
      .prepare(
        "INSERT INTO kv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(this.#metaKey(key), value);
  }

  #head(deviceId: string): number {
    return this.#store.deviceHeads().find((head) => head.deviceId === deviceId)?.seq ?? 0;
  }

  #pendingOps(): number {
    const pushed = this.#epochMatches() ? Number(this.#meta(META_PUSHED) ?? 0) : 0;
    return Math.max(0, this.#head(this.#store.deviceId) - pushed);
  }

  #epoch(key: Uint8Array) {
    return `${this.#transport!.kind}:${this.#transport!.label}:${keyId(key)}`;
  }

  #epochMatches(): boolean {
    try {
      const key = readKey(this.#paths);
      return key !== null && this.#meta(META_EPOCH) === this.#epoch(key);
    } catch {
      return false;
    }
  }

  /** Waiting for a key that no other device has used here yet: nothing to sync, nothing wrong. */
  #dormant(): boolean {
    if (!this.#options.requireKey || this.#lastError !== null) return false;
    try {
      return readKey(this.#paths) === null;
    } catch {
      return false;
    }
  }

  async #othersWrote(transport: SyncTransport): Promise<boolean> {
    const self = this.#store.deviceId;
    return (await transport.list("ops/")).some((item) => {
      const segment = parseSegment(item.key);
      return segment !== null && segment.deviceId !== self;
    });
  }

  #forgetCount(): number {
    const row = this.#store.db
      .prepare(
        "SELECT COUNT(DISTINCT json_extract(payload, '$.id')) AS n FROM op WHERE type = 'forget'",
      )
      .get();
    return Number(row?.n ?? 0);
  }

  async #run(): Promise<void> {
    const transport = this.#transport!;
    const errors: Array<string> = [];
    let offline = false;
    this.#syncing = true;
    try {
      const key = this.#options.requireKey ? readKey(this.#paths) : ensureKey(this.#paths);
      if (key === null) {
        if (await this.#othersWrote(transport)) throw new Error(MISSING_KEY_MESSAGE);
        return;
      }
      const epoch = this.#epoch(key);
      const fresh = this.#meta(META_EPOCH) !== epoch;
      const added = await this.#pull(transport, key, errors);
      const pushed = await this.#push(transport, key, fresh, errors);
      if (fresh) this.#setMeta(META_EPOCH, epoch);
      if (pushed > 0 || fresh || !this.#announced) {
        await this.#announce(transport, key);
        this.#announced = true;
      }
      await this.#readDevices(transport, key, errors);
      this.#lastSyncedAt = Date.now();
      if (added > 0) this.#options.onRemoteOps?.();
    } catch (error) {
      if (error instanceof SyncOfflineError) offline = true;
      else errors.push(message(error));
    } finally {
      this.#syncing = false;
      this.#offline = offline;
      this.#lastError = offline ? null : errors.length > 0 ? errors.join("; ").slice(0, 500) : null;
    }
  }

  async #pull(transport: SyncTransport, key: Uint8Array, errors: Array<string>): Promise<number> {
    const self = this.#store.deviceId;
    const byDevice = new Map<string, Array<Segment>>();
    for (const item of await transport.list("ops/")) {
      const segment = parseSegment(item.key);
      if (!segment || segment.deviceId === self) continue;
      byDevice.set(segment.deviceId, [...(byDevice.get(segment.deviceId) ?? []), segment]);
    }
    const incoming: Array<Op> = [];
    const heads = new Map(this.#store.deviceHeads().map((head) => [head.deviceId, head.seq]));
    for (const [deviceId, segments] of byDevice) {
      let head = heads.get(deviceId) ?? 0;
      segments.sort((a, b) => a.first - b.first || b.last - a.last);
      for (const segment of segments) {
        if (segment.last <= head) continue;
        // A gap usually means the file is still syncing in; never skip past it.
        if (segment.first > head + 1) break;
        try {
          const body = await transport.get(segment.key);
          if (!body) break;
          const ops = decodeOps(open(key, segment.key, body), segment);
          const range = new Set(ops.map((op) => op.seq));
          for (let seq = Math.max(segment.first, head + 1); seq <= segment.last; seq += 1) {
            if (!range.has(seq)) throw new Error(`missing op ${seq}`);
          }
          incoming.push(...ops.filter((op) => op.seq > head));
          head = segment.last;
        } catch (error) {
          if (error instanceof SyncOfflineError) throw error;
          if (error instanceof SyncKeyError && !errors.includes(KEY_MISMATCH_MESSAGE)) {
            errors.unshift(KEY_MISMATCH_MESSAGE);
          }
          errors.push(`Skipped ${segment.key}: ${message(error)}`);
          break;
        }
      }
    }
    if (incoming.length === 0) return 0;
    const { added } = this.#store.ingest(incoming);
    return added;
  }

  /**
   * Erasure: `erase` redacts op payloads and emits `forget`; `ingest` scrubs every device's
   * copies when it arrives. Whenever the forgotten set grows, this device re-seals its own
   * segments that hold redacted ops, so a stored segment can never bring erased text back.
   */
  async #push(
    transport: SyncTransport,
    key: Uint8Array,
    fresh: boolean,
    errors: Array<string>,
  ): Promise<number> {
    const self = this.#store.deviceId;
    const forgetCount = this.#forgetCount();
    const forgetsChanged = Number(this.#meta(META_FORGETS) ?? 0) !== forgetCount;
    let pushedSeq = fresh ? 0 : Number(this.#meta(META_PUSHED) ?? 0);

    if (fresh || forgetsChanged) {
      const mine = (await transport.list(`ops/${self}/`))
        .map((item) => parseSegment(item.key))
        .filter((segment): segment is Segment => segment !== null && segment.deviceId === self);
      const localHead = this.#head(self);
      const redacted = fresh ? null : this.#redactedSeqs();
      let ok = true;
      for (const segment of mine) {
        if (segment.last > localHead) continue;
        if (redacted && !redacted.some((seq) => seq >= segment.first && seq <= segment.last)) {
          continue;
        }
        const ops = this.#store.opsByDevice(
          self,
          segment.first - 1,
          segment.last - segment.first + 1,
        );
        if (ops.length !== segment.last - segment.first + 1) continue;
        try {
          await transport.put(segment.key, seal(key, segment.key, encodeOps(ops)));
          if (fresh) pushedSeq = Math.max(pushedSeq, segment.last);
        } catch (error) {
          if (error instanceof SyncOfflineError) throw error;
          ok = false;
          errors.push(`Rewrite ${segment.key}: ${message(error)}`);
        }
      }
      if (fresh && !ok) throw new Error("Could not re-seal existing segments");
      if (ok) this.#setMeta(META_FORGETS, String(forgetCount));
    }

    let pushed = 0;
    for (;;) {
      const ops = this.#store.opsByDevice(self, pushedSeq, SEGMENT_MAX_OPS);
      if (ops.length === 0) break;
      const objectKey = segmentKey(self, ops[0]!.seq, ops[ops.length - 1]!.seq);
      await transport.put(objectKey, seal(key, objectKey, encodeOps(ops)));
      pushedSeq = ops[ops.length - 1]!.seq;
      pushed += ops.length;
      this.#setMeta(META_PUSHED, String(pushedSeq));
    }
    if (fresh) this.#setMeta(META_PUSHED, String(pushedSeq));
    return pushed;
  }

  #redactedSeqs(): ReadonlyArray<number> {
    return this.#store.db
      .prepare(
        `SELECT seq FROM op WHERE device_id = ? AND (
           (type IN ('memory.assert', 'reinforce', 'entity.upsert') AND json_extract(payload, '$.id')
             IN (SELECT json_extract(payload, '$.id') FROM op WHERE type = 'forget'))
           OR (type = 'scope.hibernate' AND json_extract(payload, '$.capsule') = ?))`,
      )
      .all(this.#store.deviceId, ERASED_TEXT)
      .map((row) => Number(row.seq));
  }

  async #announce(transport: SyncTransport, key: Uint8Array) {
    const self = this.#store.deviceId;
    const record: DeviceRecord = {
      deviceId: self,
      name: this.#options.deviceName ?? null,
      lastSeenAt: Date.now(),
      headSeq: this.#head(self),
    };
    const objectKey = deviceKey(self);
    await transport.put(
      objectKey,
      seal(key, objectKey, new TextEncoder().encode(JSON.stringify(record))),
    );
  }

  async #readDevices(transport: SyncTransport, key: Uint8Array, errors: Array<string>) {
    for (const info of await transport.list("devices/")) {
      const match = DEVICE_FILE.exec(info.key);
      if (!match) continue;
      const cached = this.#devices.get(match[1]!);
      if (cached && cached.info.modifiedAt === info.modifiedAt && cached.info.size === info.size) {
        continue;
      }
      try {
        const body = await transport.get(info.key);
        if (!body) continue;
        const raw = JSON.parse(new TextDecoder().decode(open(key, info.key, body))) as Record<
          string,
          unknown
        >;
        if (raw.deviceId !== match[1]) throw new Error("device id mismatch");
        this.#devices.set(match[1]!, {
          info,
          record: {
            deviceId: match[1]!,
            name: typeof raw.name === "string" ? raw.name : null,
            lastSeenAt: typeof raw.lastSeenAt === "number" ? raw.lastSeenAt : null,
            headSeq: typeof raw.headSeq === "number" ? raw.headSeq : 0,
          },
        });
      } catch (error) {
        if (error instanceof SyncOfflineError) throw error;
        errors.push(`Skipped ${info.key}: ${message(error)}`);
      }
    }
  }
}
