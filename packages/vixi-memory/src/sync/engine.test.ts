import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { memoryPathsFor, type MemoryPaths } from "../core/paths.ts";
import { MemoryStore } from "../core/store.ts";
import { ensureKey, exportKey, joinKey, open } from "./crypto.ts";
import { SEGMENT_MAX_OPS, SyncEngine } from "./engine.ts";
import { createFolderTransport } from "./transports.ts";

const T0 = Date.UTC(2026, 0, 1);
const engines: Array<SyncEngine> = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
});

const tempDir = (label: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), label));

interface Device {
  readonly store: MemoryStore;
  readonly paths: MemoryPaths;
  readonly engine: SyncEngine;
  remote: number;
}

const device = (id: string, clock: { now: number }, folder: string, keyFrom?: MemoryPaths) => {
  const paths = memoryPathsFor(tempDir(`memory-${id}-`));
  if (keyFrom) joinKey(paths, exportKey(keyFrom));
  else ensureKey(paths);
  const store = MemoryStore.open({
    storage: openNodeSqlite(":memory:"),
    deviceId: id,
    clock: () => clock.now,
  });
  const result: Device = { store, paths, engine: undefined as never, remote: 0 };
  const engine = SyncEngine.start({
    store,
    paths,
    config: { transport: "folder", dir: folder },
    deviceName: id,
    intervalMs: 3_600_000,
    onRemoteOps: () => {
      result.remote += 1;
    },
  });
  engines.push(engine);
  return Object.assign(result, { engine });
};

const dump = (store: MemoryStore) => ({
  memory: store.db.prepare("SELECT * FROM memory ORDER BY id").all(),
  entity: store.db.prepare("SELECT * FROM entity ORDER BY id").all(),
  link: store.db.prepare("SELECT * FROM link ORDER BY id").all(),
  memory_entity: store.db
    .prepare("SELECT * FROM memory_entity ORDER BY memory_id, entity_id, role")
    .all(),
  list: store.list({ states: ["active", "archived", "superseded"] }).items,
  ops: store.ops(),
});

/** Every sealed op object in the folder, decrypted. */
const folderText = (folder: string, key: Uint8Array) => {
  const transport = createFolderTransport(folder);
  return transport
    .list("ops/")
    .then((items) =>
      Promise.all(
        items.map(async (item) =>
          new TextDecoder().decode(open(key, item.key, (await transport.get(item.key))!)),
        ),
      ),
    )
    .then((texts) => texts.join("\n"));
};

const seed = (a: Device, b: Device, c: Device, clock: { now: number }) => {
  const repo = { repo: "repo:github.com/acme/web" };
  a.store.remember({ statement: "Prefers npm", origin: "user" }, {});
  a.store.remember(
    { statement: "The web app deploys from the main branch", origin: "agent", about: ["Vercel"] },
    repo,
  );
  clock.now += 1_000;
  b.store.remember({ statement: "Prefers pnpm now", origin: "user" }, {});
  b.store.remember({ statement: "Use vitest for unit tests", origin: "agent", kind: "rule" }, repo);
  clock.now += 1_000;
  c.store.remember({ statement: "Prefers yarn for installs", origin: "user" }, {});
  c.store.remember({ statement: "Releases are tagged every Friday", origin: "user" }, repo);
};

describe("sync engine over a folder", () => {
  it.each([
    ["a", "b", "c", "a", "b"],
    ["c", "b", "a", "c", "b"],
  ])("converges three devices whatever the order (%s %s %s %s %s)", async (...order) => {
    const folder = tempDir("memory-folder-");
    const clock = { now: T0 };
    const a = device("deviceaa", clock, folder);
    const b = device("devicebb", clock, folder, a.paths);
    const c = device("devicecc", clock, folder, a.paths);
    const devices: Record<string, Device> = { a, b, c };
    for (const entry of Object.values(devices)) await entry.engine.syncNow();
    seed(a, b, c, clock);
    for (const name of order) await devices[name]!.engine.syncNow();

    expect(dump(b.store)).toEqual(dump(a.store));
    expect(dump(c.store)).toEqual(dump(a.store));
    const preferences = a.store.list({ kinds: ["preference"] }).items.map((item) => item.text);
    expect(preferences).toEqual(["Prefers yarn for installs"]);

    const before = a.store.opCount();
    const files = (await createFolderTransport(folder).list("ops/")).length;
    const remoteCalls = [a.remote, b.remote, c.remote];
    for (const entry of [a, b, c]) {
      const status = await entry.engine.syncNow();
      expect(status.lastError).toBeNull();
      expect(status.pendingOps).toBe(0);
      expect(status.enabled).toBe(true);
      expect(status.transport).toBe("folder");
      expect(status.target).toBe(folder);
      expect(status.devices.map((item) => item.deviceId)).toEqual([
        "deviceaa",
        "devicebb",
        "devicecc",
      ]);
    }
    expect([a, b, c].map((entry) => entry.store.opCount())).toEqual([before, before, before]);
    expect((await createFolderTransport(folder).list("ops/")).length).toBe(files);
    expect([a.remote, b.remote, c.remote]).toEqual(remoteCalls);
  });

  it("splits large pushes into segments and reports pending ops", async () => {
    const folder = tempDir("memory-folder-");
    const clock = { now: T0 };
    const a = device("deviceaa", clock, folder);
    await a.engine.syncNow();
    for (let index = 0; index < SEGMENT_MAX_OPS + 20; index += 1) {
      clock.now += 1;
      a.store.remember(
        { statement: `Project codename number ${index} is Falcon`, origin: "user" },
        {},
      );
    }
    expect(a.engine.status().pendingOps).toBeGreaterThan(SEGMENT_MAX_OPS);
    expect((await a.engine.syncNow()).pendingOps).toBe(0);
    const keys = (await createFolderTransport(folder).list("ops/deviceaa/")).map((i) => i.key);
    expect(keys.length).toBeGreaterThan(1);
    const b = device("devicebb", clock, folder, a.paths);
    await b.engine.syncNow();
    expect(b.store.opCount()).toBe(a.store.opCount());
  });

  it("skips corrupt and foreign files without ingesting them", async () => {
    const folder = tempDir("memory-folder-");
    const clock = { now: T0 };
    const a = device("deviceaa", clock, folder);
    a.store.remember({ statement: "Prefers dark mode in editors", origin: "user" }, {});
    await a.engine.syncNow();

    const [segment] = await createFolderTransport(folder).list("ops/deviceaa/");
    const path = NodePath.join(folder, segment!.key);
    const bytes = NodeFS.readFileSync(path);
    bytes[bytes.length - 3]! ^= 0xff;
    NodeFS.writeFileSync(path, bytes);
    NodeFS.mkdirSync(NodePath.join(folder, "ops/devicezz"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(folder, "ops/devicezz/000000000001-000000000003.jsonl.zst.enc"),
      "garbage",
    );
    NodeFS.writeFileSync(NodePath.join(folder, "ops/devicezz/notes.txt"), "hello");

    const b = device("devicebb", clock, folder, a.paths);
    const status = await b.engine.syncNow();
    expect(status.lastError).toContain("Skipped ops/deviceaa/");
    expect(status.lastError).toContain("Skipped ops/devicezz/");
    expect(b.store.list().items).toEqual([]);
    expect(b.store.ops().filter((op) => op.deviceId !== "devicebb")).toEqual([]);

    // A device with a different vault key cannot read anything either.
    const stranger = device("devicecc", clock, folder);
    expect((await stranger.engine.syncNow()).lastError).toContain("Skipped");
    expect(stranger.store.list().items).toEqual([]);
  });

  it("never resurrects an erased memory, even from a stale copy of an old segment", async () => {
    const folder = tempDir("memory-folder-");
    const clock = { now: T0 };
    const a = device("deviceaa", clock, folder);
    const b = device("devicebb", clock, folder, a.paths);
    const key = ensureKey(a.paths);
    const secret = "partner is called Robin";
    const { memory } = a.store.remember({ statement: `My ${secret}`, origin: "user" }, {});
    const fromB = b.store.remember({ statement: "My dentist is Dr Okafor", origin: "user" }, {});
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(JSON.stringify(b.store.ops())).toContain(secret);

    const [original] = await createFolderTransport(folder).list("ops/deviceaa/");
    const stale = NodeFS.readFileSync(NodePath.join(folder, original!.key));

    // B quotes it, in a reinforcement and a capsule, and pushes before it hears about the erase.
    clock.now += 1_000;
    b.store.boost(memory.id, { sourceKind: "capture", quote: "Robin's birthday is in May" });
    const capsule = { scope: "repo:github.com/acme/web", capsule: `- My ${secret}` };
    b.store.applyPlan(() => ({
      count: 1,
      ops: [{ type: "scope.hibernate", payload: { ...capsule, ids: [memory.id] } }],
    }));
    await b.engine.syncNow();
    a.store.erase(memory.id);
    b.store.erase(fromB.memory.id);
    await a.engine.syncNow();
    expect(JSON.stringify(a.store.ops())).not.toContain("birthday");
    await b.engine.syncNow();
    await a.engine.syncNow();
    for (const entry of [a, b]) {
      expect(JSON.stringify(entry.store.ops())).not.toContain(secret);
      expect(JSON.stringify(entry.store.ops())).not.toContain("birthday");
      expect(JSON.stringify(entry.store.ops())).not.toContain("Okafor");
      expect(entry.store.list({ query: "Robin" }).items).toEqual([]);
    }
    const sealed = await folderText(folder, key);
    expect(sealed).not.toContain(secret);
    expect(sealed).not.toContain("birthday");
    expect(sealed).not.toContain("Okafor");

    // Put the pre-erase segment back, as a lagging sync client might, then join a new device.
    NodeFS.writeFileSync(NodePath.join(folder, original!.key), stale);
    const c = device("devicecc", clock, folder, a.paths);
    await c.engine.syncNow();
    expect(JSON.stringify(c.store.ops())).not.toContain(secret);
    expect(c.store.list({ states: ["active", "archived", "superseded"] }).items).toEqual(
      a.store.list({ states: ["active", "archived", "superseded"] }).items,
    );
    expect(dump(c.store)).toEqual(dump(a.store));
  });

  it("re-seals its own segments after joining a new key", async () => {
    const folder = tempDir("memory-folder-");
    const clock = { now: T0 };
    const a = device("deviceaa", clock, folder);
    a.store.remember({ statement: "Prefers tabs over spaces", origin: "user" }, {});
    await a.engine.syncNow();
    const other = memoryPathsFor(tempDir("memory-other-"));
    joinKey(a.paths, exportKey(other), { force: true });
    expect((await a.engine.syncNow()).lastError).toBeNull();
    const b = device("devicebb", clock, folder, other);
    expect((await b.engine.syncNow()).lastError).toBeNull();
    expect(b.store.list().items.map((item) => item.text)).toEqual(["Prefers tabs over spaces"]);
  });

  it("is disabled without config and never throws from start", async () => {
    const paths = memoryPathsFor(tempDir("memory-off-"));
    const store = MemoryStore.open({ storage: openNodeSqlite(":memory:"), deviceId: "deviceaa" });
    const off = SyncEngine.start({ store, paths, config: null });
    engines.push(off);
    expect(await off.syncNow()).toMatchObject({ enabled: false, transport: null, pendingOps: 0 });
    NodeFS.writeFileSync(paths.config, "{not json");
    const broken = SyncEngine.start({ store, paths });
    engines.push(broken);
    expect(broken.status()).toMatchObject({ enabled: false });
    expect(broken.status().lastError).toContain("Sync config");
  });
});
