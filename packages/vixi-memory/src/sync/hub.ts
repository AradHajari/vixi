/**
 * Every sync engine one long-running process keeps over a store: the one `config.json`/env
 * configures, which follows edits to that file without a restart, plus a host's live links to
 * the user's other devices. Engines never share progress state, so any mix can run at once.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { MemoryPaths } from "../core/paths.ts";
import type { MemoryStore } from "../core/store.ts";
import { loadSyncConfig } from "./config.ts";
import { SyncEngine } from "./engine.ts";
import { createFolderTransport, createTransport } from "./transports.ts";
import type { MemorySyncDevice, MemorySyncStatus, SyncTransport } from "./types.ts";

/** Under the memory dir: the opaque segments linked devices leave here and read back. */
export const PEER_INBOX_DIR = "peer-sync";
const PEER_INBOX_LABEL = "linked devices";
const DEFAULT_CONFIG_POLL_MS = 2_000;
const PEER_INTERVAL_MS = 30_000;
const PEER_WAKE_MS = 30_000;

export interface SyncHubOptions {
  readonly store: MemoryStore;
  readonly paths: MemoryPaths;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly deviceName?: string | undefined;
  readonly intervalMs?: number | undefined;
  readonly debounceMs?: number | undefined;
  /** How often `config.json` is checked for edits (one stat). 0 turns the check off. */
  readonly configPollMs?: number | undefined;
  readonly onRemoteOps?: (() => void) | undefined;
  /** Keep a peer inbox that linked devices read and write through `peerInbox`. */
  readonly peerInbox?: boolean | undefined;
}

/** A live link to another device. A new `transport` object for the same id restarts its engine. */
export interface SyncPeer {
  readonly id: string;
  readonly transport: SyncTransport;
}

interface Configured {
  readonly fingerprint: string;
  readonly signature: string;
  readonly engine: SyncEngine | null;
  readonly error: string | null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const mergeSyncStatus = (
  deviceId: string,
  engines: ReadonlyArray<SyncEngine>,
  configError: string | null = null,
): MemorySyncStatus => {
  const entries = engines.map((engine) => ({ status: engine.status(), offline: engine.offline }));
  const enabled = entries.filter((entry) => entry.status.enabled);
  // A sleeping laptop is not an error: offline links drop out of the label until they answer.
  const online = enabled.filter((entry) => !entry.offline);
  const shown = online.length > 0 ? online : enabled;
  const unique = (values: ReadonlyArray<string | null>) => [
    ...new Set(values.filter((value): value is string => value !== null)),
  ];
  const devices = new Map<string, MemorySyncDevice>();
  for (const { status } of entries) {
    for (const device of status.devices) {
      const known = devices.get(device.deviceId);
      devices.set(device.deviceId, {
        deviceId: device.deviceId,
        name: known?.name ?? device.name,
        lastSeenAt: Math.max(known?.lastSeenAt ?? 0, device.lastSeenAt ?? 0) || null,
      });
    }
  }
  const errors = unique([configError, ...online.map((entry) => entry.status.lastError)]);
  const synced = entries.map((entry) => entry.status.lastSyncedAt ?? 0);
  return {
    enabled: enabled.length > 0,
    transport: unique(shown.map((entry) => entry.status.transport)).join(" + ") || null,
    target: unique(online.map((entry) => entry.status.target)).join(" · ") || null,
    deviceId,
    devices: [...devices.values()].sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1)),
    lastSyncedAt: Math.max(0, ...synced) || null,
    lastError: errors.length > 0 ? errors.join("; ").slice(0, 500) : null,
    pendingOps: Math.max(0, ...enabled.map((entry) => entry.status.pendingOps)),
    syncing: entries.some((entry) => entry.status.syncing),
  };
};

export class SyncHub {
  readonly #options: SyncHubOptions;
  readonly #inboxDir: string;
  #configured: Configured;
  #inbox: SyncEngine | null = null;
  readonly #peers = new Map<string, { transport: SyncTransport; engine: SyncEngine }>();
  #poll: ReturnType<typeof setInterval> | null = null;
  #lastWake = 0;
  #keyStamp: string | null = null;
  #stopped = false;
  /** What linked devices read and write; a write here wakes this device's inbox engine. */
  readonly peerInbox: SyncTransport | null;

  private constructor(options: SyncHubOptions) {
    this.#options = options;
    this.#inboxDir = NodePath.join(options.paths.dir, PEER_INBOX_DIR);
    this.#configured = { fingerprint: "", signature: "", engine: null, error: null };
    this.peerInbox = options.peerInbox ? this.#inboxTransport() : null;
  }

  /** Never throws and never blocks; engines run in the background. */
  static start(options: SyncHubOptions): SyncHub {
    const hub = new SyncHub(options);
    hub.reload();
    if (hub.peerInbox && NodeFS.existsSync(NodePath.join(hub.#inboxDir, "ops"))) hub.#ensureInbox();
    const pollMs = options.configPollMs ?? DEFAULT_CONFIG_POLL_MS;
    if (pollMs > 0) {
      hub.#poll = setInterval(() => hub.checkConfig(), pollMs);
      hub.#poll.unref?.();
    }
    return hub;
  }

  #engines(): Array<SyncEngine> {
    return [
      ...(this.#configured.engine ? [this.#configured.engine] : []),
      ...(this.#inbox ? [this.#inbox] : []),
      ...[...this.#peers.values()].map((peer) => peer.engine),
    ];
  }

  status(): MemorySyncStatus {
    return mergeSyncStatus(this.#options.store.deviceId, this.#engines(), this.#configured.error);
  }

  async syncNow(): Promise<MemorySyncStatus> {
    this.checkConfig();
    await Promise.all(this.#engines().map((engine) => engine.syncNow()));
    return this.status();
  }

  notifyLocalWrite(): void {
    for (const engine of this.#engines()) engine.notifyLocalWrite();
  }

  #fingerprint(): string {
    const env = this.#options.env ?? process.env;
    const stat = NodeFS.statSync(this.#options.paths.config, { throwIfNoEntry: false });
    return [env.MEMORY_SYNC_DIR?.trim() ?? "", stat?.mtimeMs, stat?.size, stat?.ino].join("|");
  }

  /** One stat: reloads only when `config.json` (or `MEMORY_SYNC_DIR`) changed since last time. */
  checkConfig(): void {
    if (this.#stopped) return;
    let fingerprint: string;
    let keyStamp: string;
    try {
      fingerprint = this.#fingerprint();
      const key = NodeFS.statSync(this.#options.paths.vaultKey, { throwIfNoEntry: false });
      keyStamp = `${key?.mtimeMs}|${key?.ino}`;
    } catch {
      return;
    }
    if (fingerprint !== this.#configured.fingerprint) this.reload();
    // `sync join` in another process: sync right away instead of on the next interval.
    if (this.#keyStamp !== null && keyStamp !== this.#keyStamp) {
      for (const engine of this.#engines()) void engine.syncNow();
    }
    this.#keyStamp = keyStamp;
  }

  /** Re-reads `config.json`/env and swaps the configured engine only if the sync config changed. */
  reload(): MemorySyncStatus {
    if (this.#stopped) return this.status();
    const options = this.#options;
    let fingerprint = "";
    try {
      fingerprint = this.#fingerprint();
    } catch {}
    let signature: string;
    let config: ReturnType<typeof loadSyncConfig> = null;
    let error: string | null = null;
    try {
      config = loadSyncConfig(options.paths, options.env);
      signature = JSON.stringify(config);
    } catch (cause) {
      error = `Sync config: ${message(cause)}`;
      signature = `error:${error}`;
    }
    const previous = this.#configured;
    if (signature === previous.signature) {
      this.#configured = { ...previous, fingerprint };
      return this.status();
    }
    let engine: SyncEngine | null = null;
    if (config !== null) {
      try {
        engine = SyncEngine.start({
          store: options.store,
          paths: options.paths,
          transport: createTransport(config),
          deviceName: options.deviceName,
          intervalMs: options.intervalMs,
          debounceMs: options.debounceMs,
          onRemoteOps: options.onRemoteOps,
          // The old engine's last run must land before this one reads the shared progress.
          after: previous.engine?.stop(),
        });
      } catch (cause) {
        error = `Sync config: ${message(cause)}`;
      }
    }
    if (engine === null) void previous.engine?.stop();
    this.#configured = { fingerprint, signature, engine, error };
    return this.status();
  }

  /** Replaces the set of live links; unchanged ones keep their engine. */
  setPeers(peers: ReadonlyArray<SyncPeer>): void {
    if (this.#stopped) return;
    const wanted = new Map(peers.map((peer) => [peer.id, peer.transport]));
    for (const [id, current] of this.#peers) {
      if (wanted.get(id) === current.transport) continue;
      this.#peers.delete(id);
      const transport = wanted.get(id);
      const stopping = current.engine.stop();
      if (transport)
        this.#peers.set(id, { transport, engine: this.#peerEngine(id, transport, stopping) });
    }
    for (const [id, transport] of wanted) {
      if (!this.#peers.has(id)) {
        this.#peers.set(id, { transport, engine: this.#peerEngine(id, transport) });
      }
    }
    if (peers.length > 0 && this.peerInbox) this.#ensureInbox();
  }

  #peerEngine(id: string, transport: SyncTransport, after?: Promise<unknown>) {
    return SyncEngine.start({
      store: this.#options.store,
      paths: this.#options.paths,
      transport,
      stateKey: `peer:${id}`,
      requireKey: true,
      deviceName: this.#options.deviceName,
      intervalMs: PEER_INTERVAL_MS,
      debounceMs: this.#options.debounceMs,
      onRemoteOps: this.#options.onRemoteOps,
      after,
    });
  }

  #ensureInbox(): SyncEngine | null {
    if (this.#stopped) return null;
    this.#inbox ??= SyncEngine.start({
      store: this.#options.store,
      paths: this.#options.paths,
      transport: {
        ...createFolderTransport(this.#inboxDir),
        kind: "peer",
        label: PEER_INBOX_LABEL,
      },
      stateKey: "peer-inbox",
      requireKey: true,
      deviceName: this.#options.deviceName,
      intervalMs: this.#options.intervalMs,
      debounceMs: this.#options.debounceMs,
      onRemoteOps: this.#options.onRemoteOps,
    });
    return this.#inbox;
  }

  /** A linked device reaching this one is the best sign it woke up: retry links that were offline. */
  #wakePeers() {
    const now = Date.now();
    if (now - this.#lastWake < PEER_WAKE_MS) return;
    this.#lastWake = now;
    for (const { engine } of this.#peers.values()) if (engine.offline) void engine.syncNow();
  }

  #inboxTransport(): SyncTransport {
    const folder = createFolderTransport(this.#inboxDir);
    return {
      kind: "peer",
      label: PEER_INBOX_LABEL,
      list: (prefix) => {
        this.#wakePeers();
        return folder.list(prefix);
      },
      get: (key) => folder.get(key),
      put: async (key, body) => {
        await folder.put(key, body);
        this.#ensureInbox()?.notifyLocalWrite();
        this.#wakePeers();
      },
    };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    const engines = this.#engines();
    this.#configured = { ...this.#configured, engine: null };
    this.#inbox = null;
    this.#peers.clear();
    await Promise.all(engines.map((engine) => engine.stop()));
  }
}
