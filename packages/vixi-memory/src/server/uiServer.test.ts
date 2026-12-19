import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { openNodeSqlite } from "../core/adapters/nodeSqlite.ts";
import { memoryPathsFor } from "../core/paths.ts";
import { MemoryStore } from "../core/store.ts";
import { startUiServer, type UiServer } from "./uiServer.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const setup = async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-ui-"));
  const uiDir = NodePath.join(dir, "dist-ui");
  NodeFS.mkdirSync(NodePath.join(uiDir, "assets"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(uiDir, "index.html"), "<!doctype html><title>memory</title>");
  NodeFS.writeFileSync(NodePath.join(uiDir, "assets", "app.js"), "console.log('memory')");
  const paths = memoryPathsFor(NodePath.join(dir, "memory"));
  const store = MemoryStore.open({ storage: openNodeSqlite(paths.db) });
  const server = await startUiServer({ store, paths, port: 0, uiDir, context: { cwd: dir } });
  cleanup.push(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  cleanup.push(() => store.close());
  cleanup.push(() => server.close());
  return { store, server, paths };
};

interface Reply {
  status: number;
  headers: NodeHttp.IncomingHttpHeaders;
  body: string;
}

const send = (
  server: UiServer,
  options: {
    path: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
    token?: string | null;
  },
) =>
  new Promise<Reply>((resolve, reject) => {
    const headers: Record<string, string> = {
      host: `127.0.0.1:${server.port}`,
      ...(options.token === null ? {} : { "x-memory-token": options.token ?? server.token }),
      ...options.headers,
    };
    const req = NodeHttp.request(
      {
        host: "127.0.0.1",
        port: server.port,
        path: options.path,
        method: options.method ?? "GET",
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });

const api = (server: UiServer, method: string, args: ReadonlyArray<unknown> = []) =>
  send(server, {
    path: `/api/${method}`,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ args }),
  }).then((reply) => ({
    ...reply,
    json: JSON.parse(reply.body) as { ok: boolean; value?: unknown; error?: string },
  }));

describe("memory UI server", () => {
  it("rejects missing or wrong tokens, foreign hosts and origins", async () => {
    const { server } = await setup();
    const port = server.port;
    expect((await send(server, { path: "/api/list", method: "POST", token: null })).status).toBe(
      403,
    );
    expect((await send(server, { path: "/api/list", method: "POST", token: "wrong" })).status).toBe(
      403,
    );
    for (const host of [
      `evil.com:${port}`,
      `127.0.0.1.evil.com:${port}`,
      `127.0.0.1:${port + 1}`,
    ]) {
      expect(
        (await send(server, { path: "/api/list", method: "POST", headers: { host } })).status,
      ).toBe(403);
      expect((await send(server, { path: "/", headers: { host } })).status).toBe(403);
    }
    expect(
      (
        await send(server, {
          path: "/api/list",
          method: "POST",
          headers: { origin: "https://evil.com" },
        })
      ).status,
    ).toBe(403);
    expect((await send(server, { path: "/api/constructor", method: "POST" })).status).toBe(404);
    const ok = await api(server, "list", [{}]);
    expect(ok.status).toBe(200);
    expect(
      (
        await send(server, {
          path: "/api/list",
          method: "POST",
          headers: { origin: `http://localhost:${port}`, host: `localhost:${port}` },
          body: JSON.stringify({ args: [{}] }),
        })
      ).status,
    ).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["referrer-policy"]).toBe("no-referrer");
    expect(ok.headers["content-security-policy"]).toContain("default-src 'self'");
  });

  it("serves only dist-ui files and caps request bodies", async () => {
    const { server } = await setup();
    const index = await send(server, { path: "/", token: null });
    expect(index.status).toBe(200);
    expect(index.headers["content-type"]).toContain("text/html");
    expect((await send(server, { path: "/assets/app.js", token: null })).status).toBe(200);
    for (const path of [
      "/assets/../../package.json",
      "/assets/%2e%2e/%2e%2e/package.json",
      "/assets/..%2f..%2fpackage.json",
      "/package.json",
    ]) {
      expect((await send(server, { path, token: null })).status).toBe(404);
    }
    const big = await send(server, {
      path: "/api/remember",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.alloc(1024 * 1024 + 10, 32),
    });
    expect(big.status).toBe(413);
  });

  it("maps methods onto the store and keeps explain write-free", async () => {
    const { server, store } = await setup();
    const saved = await api(server, "remember", [
      { statement: "The user prefers tabs over spaces" },
    ]);
    expect(saved.json.ok).toBe(true);
    const id = (saved.json.value as { memory: { id: string } }).memory.id;
    const listed = await api(server, "list", [{}]);
    expect(
      (listed.json.value as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).toEqual([id]);
    const ops = store.opCount();
    const explained = await api(server, "explain", [{ query: "tabs", whyNot: id }]);
    expect((explained.json.value as { dryRun: boolean }).dryRun).toBe(true);
    expect(store.opCount()).toBe(ops);
    const pinned = await api(server, "action", [id, "pin"]);
    expect((pinned.json.value as { pinned: boolean }).pinned).toBe(true);
    expect((await api(server, "action", [id, "explode"])).status).toBe(400);
    expect((await api(server, "get", ["missing"])).json.value).toBeNull();
    expect((await api(server, "syncStatus")).json.value).toBeNull();
  });

  it("streams a change event when another connection writes", async () => {
    const { server, paths } = await setup();
    const events = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
      NodeHttp.get(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/events",
          headers: { host: `127.0.0.1:${server.port}`, "x-memory-token": server.token },
          agent: false,
        },
        resolve,
      ).on("error", reject);
    });
    cleanup.push(() => events.destroy());
    expect(events.headers["content-type"]).toContain("text/event-stream");
    let received = "";
    const changed = new Promise<string>((resolve) => {
      events.on("data", (chunk: Buffer) => {
        received += chunk.toString();
        const match = /event: change\ndata: (.+)\n\n/.exec(received);
        if (match?.[1] !== undefined) resolve(match[1]);
      });
    });
    const other = MemoryStore.open({ storage: openNodeSqlite(paths.db) });
    other.remember({ statement: "Deploys happen on Fridays", origin: "user" }, {});
    other.close();
    const data = JSON.parse(await changed) as { revision: number };
    expect(data.revision).toBeGreaterThan(0);
  });
});
