import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { memoryPathsFor, type MemoryPaths } from "../core/paths.ts";
import { MemoryStore } from "../core/store.ts";
import { ensureKey, exportKey, joinKey } from "./crypto.ts";
import { MISSING_KEY_MESSAGE } from "./engine.ts";
import { PEER_INBOX_DIR, SyncHub } from "./hub.ts";
import { createPeerTransport, PEER_OBJECT_LIMIT, PEER_SYNC_ROUTE, servePeerSync } from "./peer.ts";
import type { SyncObjectInfo, SyncTransport } from "./types.ts";

const TOKEN = "link-token";
const hubs: Array<SyncHub> = [];
const dirs: Array<string> = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((hub) => hub.stop()));
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const tempPaths = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-peer-"));
  dirs.push(dir);
  return memoryPathsFor(dir);
};

const device = (id: string, key: "new" | MemoryPaths | null) => {
  const paths = tempPaths();
  if (key === "new") ensureKey(paths);
  else if (key !== null) joinKey(paths, exportKey(key));
  const store = MemoryStore.open({ storage: openNodeSqlite(":memory:"), deviceId: id });
  const hub = SyncHub.start({
    store,
    paths,
    env: {},
    configPollMs: 0,
    intervalMs: 3_600_000,
    debounceMs: 3_600_000,
    peerInbox: true,
    deviceName: id,
  });
  hubs.push(hub);
  return { id, paths, store, hub };
};

/** A peer's routes over fetch, as the host serves them after checking the link's bearer. */
const fakePeer = (inbox: SyncTransport, token = TOKEN) => {
  const state = { online: true, requests: 0 };
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    if (!state.online) throw new TypeError("fetch failed");
    state.requests += 1;
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (headers.get("authorization") !== `Bearer ${TOKEN}`) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const body = init.body instanceof Uint8Array ? init.body : null;
    const reply = await servePeerSync(inbox, {
      method: init.method ?? "GET",
      path: url.pathname.slice(PEER_SYNC_ROUTE.length),
      query: url.searchParams,
      contentLength: body?.byteLength,
      body: async () => body,
    });
    if ("bytes" in reply)
      return new Response(new Uint8Array(reply.bytes), { status: reply.status });
    if ("json" in reply) return Response.json(reply.json, { status: reply.status });
    return new Response(null, { status: reply.status });
  };
  const transport = createPeerTransport({
    label: "Laptop",
    connect: async () => (state.online ? { url: "http://laptop.test", token } : null),
    fetch: fetch as typeof globalThis.fetch,
  });
  return { state, transport };
};

const texts = (store: MemoryStore) =>
  store
    .list({})
    .items.map((item) => item.text)
    .sort();

describe("peer link sync", () => {
  it("converges two linked devices through one's inbox without exposing plaintext", async () => {
    const a = device("deviceaa", "new");
    const b = device("devicebb", a.paths);
    a.store.remember({ statement: "Prefers dark mode everywhere", origin: "user" }, {});
    b.store.remember({ statement: "Ships on Thursdays", origin: "user" }, {});
    const peer = fakePeer(b.hub.peerInbox!);
    a.hub.setPeers([{ id: "devicebb", transport: peer.transport }]);

    expect((await a.hub.syncNow()).lastError).toBeNull();
    expect((await b.hub.syncNow()).lastError).toBeNull();
    const status = await a.hub.syncNow();
    expect(status.lastError).toBeNull();
    expect(status.transport).toBe("peer");
    expect(status.devices.map((item) => item.deviceId)).toEqual(["deviceaa", "devicebb"]);

    const both = ["Prefers dark mode everywhere", "Ships on Thursdays"];
    expect(texts(a.store)).toEqual(both);
    expect(texts(b.store)).toEqual(both);
    const raw = NodeFS.readdirSync(NodePath.join(b.paths.dir, PEER_INBOX_DIR), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => NodeFS.readFileSync(NodePath.join(entry.parentPath, entry.name), "latin1"))
      .join("");
    expect(raw).not.toContain("dark mode");
    expect(raw).not.toContain("Thursdays");
  });

  it("treats an unreachable peer as offline, not as an error", async () => {
    const a = device("deviceaa", "new");
    const b = device("devicebb", a.paths);
    const peer = fakePeer(b.hub.peerInbox!);
    peer.state.online = false;
    a.hub.setPeers([{ id: "devicebb", transport: peer.transport }]);
    const status = await a.hub.syncNow();
    expect(status.lastError).toBeNull();
    expect(status.target).toBe("linked devices");

    peer.state.online = true;
    a.store.remember({ statement: "Uses Neovim", origin: "user" }, {});
    expect((await a.hub.syncNow()).target).toBe("linked devices · Laptop");
    await b.hub.syncNow();
    expect(texts(b.store)).toEqual(["Uses Neovim"]);
  });

  it("says when this device lacks the key, and stays quiet until another device wrote", async () => {
    const a = device("deviceaa", "new");
    const b = device("devicebb", null);
    expect(b.hub.status().enabled).toBe(false);
    const peer = fakePeer(b.hub.peerInbox!);
    a.store.remember({ statement: "Prefers short commit titles", origin: "user" }, {});
    a.hub.setPeers([{ id: "devicebb", transport: peer.transport }]);
    await a.hub.syncNow();

    const status = await b.hub.syncNow();
    expect(status.enabled).toBe(true);
    expect(status.lastError).toBe(MISSING_KEY_MESSAGE);
    expect(texts(b.store)).toEqual([]);
    expect(NodeFS.existsSync(b.paths.vaultKey)).toBe(false);

    joinKey(b.paths, exportKey(a.paths));
    expect((await b.hub.syncNow()).lastError).toBeNull();
    expect(texts(b.store)).toEqual(["Prefers short commit titles"]);
  });

  it("reports a link the peer refuses", async () => {
    const a = device("deviceaa", "new");
    const b = device("devicebb", a.paths);
    const peer = fakePeer(b.hub.peerInbox!, "revoked");
    a.hub.setPeers([{ id: "devicebb", transport: peer.transport }]);
    expect((await a.hub.syncNow()).lastError).toMatch(/Laptop refused memory sync: HTTP 401/);
  });
});

describe("peer sync server", () => {
  const memoryInbox = () => {
    const objects = new Map<string, Uint8Array>();
    const inbox: SyncTransport = {
      kind: "peer",
      label: "memory",
      list: async (prefix) =>
        [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, body]): SyncObjectInfo => ({ key, size: body.length, modifiedAt: null })),
      get: async (key) => objects.get(key) ?? null,
      put: async (key, body) => {
        objects.set(key, body);
      },
    };
    return { objects, inbox };
  };
  const request = (
    method: string,
    path: string,
    query: Record<string, string>,
    body?: Uint8Array,
  ) => ({
    method,
    path,
    query: new URLSearchParams(query),
    contentLength: body?.byteLength,
    body: async () => body ?? null,
  });

  it("stores only sync objects and caps their size", async () => {
    const { objects, inbox } = memoryInbox();
    const segment = "ops/deviceaa/000000000001-000000000002.jsonl.zst.enc";
    const body = new Uint8Array([1, 2, 3]);
    expect(await servePeerSync(inbox, request("PUT", "/object", { key: segment }, body))).toEqual({
      status: 204,
    });
    expect(objects.get(segment)).toEqual(body);
    for (const key of ["../vault.key", "ops/../../x", "notes.txt", "devices/a.json"]) {
      expect((await servePeerSync(inbox, request("PUT", "/object", { key }, body))).status).toBe(
        400,
      );
    }
    const big = new Uint8Array(PEER_OBJECT_LIMIT + 1);
    expect(
      (await servePeerSync(inbox, request("PUT", "/object", { key: segment }, big))).status,
    ).toBe(413);
    expect(await servePeerSync(inbox, request("GET", "/list", { prefix: "ops/" }))).toEqual({
      status: 200,
      json: [{ key: segment, size: 3, modifiedAt: null }],
    });
    expect((await servePeerSync(inbox, request("GET", "/list", { prefix: "../" }))).status).toBe(
      400,
    );
    expect(
      (await servePeerSync(inbox, request("GET", "/object", { key: segment.replace("1-", "3-") })))
        .status,
    ).toBe(404);
    expect(
      (await servePeerSync(inbox, request("DELETE", "/object", { key: segment }))).status,
    ).toBe(405);
  });
});
