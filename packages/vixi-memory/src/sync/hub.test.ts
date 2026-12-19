import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { memoryPathsFor } from "../core/paths.ts";
import { MemoryStore } from "../core/store.ts";
import { saveSyncConfig } from "./config.ts";
import { ensureKey } from "./crypto.ts";
import { SyncHub } from "./hub.ts";
import { createFolderTransport } from "./transports.ts";

const hubs: Array<SyncHub> = [];
const dirs: Array<string> = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((hub) => hub.stop()));
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const tempDir = (label: string) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), label));
  dirs.push(dir);
  return dir;
};

const setup = (env: NodeJS.ProcessEnv = {}) => {
  const paths = memoryPathsFor(tempDir("memory-hub-"));
  ensureKey(paths);
  const store = MemoryStore.open({ storage: openNodeSqlite(":memory:"), deviceId: "deviceaa" });
  store.remember({ statement: "Prefers tabs over spaces", origin: "user" }, {});
  const hub = SyncHub.start({ store, paths, env, configPollMs: 0, intervalMs: 3_600_000 });
  hubs.push(hub);
  return { paths, store, hub };
};

const segments = async (dir: string) => (await createFolderTransport(dir).list("ops/")).length;

describe("sync hub config reload", () => {
  it("follows config.json edits without a restart", async () => {
    const { paths, hub } = setup();
    expect(hub.status()).toMatchObject({ enabled: false, lastError: null });

    const first = tempDir("memory-sync-a-");
    saveSyncConfig(paths, { transport: "folder", dir: first });
    hub.checkConfig();
    expect(hub.status()).toMatchObject({ enabled: true, transport: "folder", target: first });
    const synced = await hub.syncNow();
    expect(synced.lastError).toBeNull();
    expect(await segments(first)).toBeGreaterThan(0);

    // Rewriting the same config keeps the running engine and its progress.
    saveSyncConfig(paths, { transport: "folder", dir: first });
    hub.checkConfig();
    expect(hub.status().lastSyncedAt).toBe(synced.lastSyncedAt);

    // A new target re-pushes everything there once the old engine has stopped.
    const second = tempDir("memory-sync-b-");
    saveSyncConfig(paths, { transport: "folder", dir: second });
    hub.checkConfig();
    expect(hub.status()).toMatchObject({ target: second, lastSyncedAt: null });
    expect((await hub.syncNow()).lastError).toBeNull();
    expect(await segments(second)).toBeGreaterThan(0);

    NodeFS.writeFileSync(paths.config, JSON.stringify({ sync: { transport: "ftp" } }));
    hub.checkConfig();
    expect(hub.status()).toMatchObject({ enabled: false });
    expect(hub.status().lastError).toMatch(/Sync config: Unknown sync transport/);

    saveSyncConfig(paths, null);
    expect(hub.reload()).toMatchObject({ enabled: false, lastError: null });
  });

  it("prefers MEMORY_SYNC_DIR over the file", () => {
    const dir = tempDir("memory-sync-env-");
    const { paths, hub } = setup({ MEMORY_SYNC_DIR: dir });
    saveSyncConfig(paths, { transport: "folder", dir: tempDir("memory-sync-file-") });
    hub.checkConfig();
    expect(hub.status().target).toBe(dir);
  });
});
