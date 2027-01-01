// oxlint-disable effecttsgo/node-builtin-import -- the fake Nightbook is a plain node:http server the service reaches over a real socket
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { NightbookRequest } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { injectMcpAppCsp } from "@t3tools/shared/mcpApp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as NightbookService from "./NightbookService.ts";

const TOKEN = "the-token";
const VERSION = "0.2.1";
const PAGE = "<!doctype html><html><p>Window</p></html>";
const testLayer = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

/** Nightbook's background process, as far as this server sees it. */
const fakeProcess = (key = TOKEN, onHello = () => {}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const asked: Array<string> = [];
      const server = NodeHttp.createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const url = new URL(request.url ?? "", "http://nightbook");
        if (url.pathname === "/api/hello") {
          onHello();
          const secret = `nightbook ${key} ${url.searchParams.get("nonce")}`;
          const proof = NodeCrypto.createHash("sha256").update(secret).digest("hex");
          response.end(JSON.stringify({ proof }));
          return;
        }
        asked.push(`${request.method} ${request.url} ${body}`.trim());
        const json = (status: number, answer: unknown) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(answer));
        };
        if (request.headers.authorization !== `Bearer ${TOKEN}`)
          json(401, { error: "Who are you?" });
        else if (request.url === "/embedded.html") response.end(PAGE);
        else if (request.url === "/api/erase")
          json(400, { error: "No such folder", help: "Name it", needs: "folder" });
        else if (request.url === "/api/notes/gone")
          json(404, { error: "This note no longer exists" });
        else json(200, { asked: request.url });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { asked, server, port: (server.address() as NodeNet.AddressInfo).port };
    }),
    ({ server }) =>
      Effect.promise(() => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      }),
  );

/** The port of a process that is gone. */
const closedPort = fakeProcess().pipe(
  Effect.map(({ port }) => port),
  Effect.scoped,
);

const ask = (
  nightbook: NightbookService.NightbookService["Service"],
  request: NightbookRequest,
  start = true,
) => nightbook.request({ ...request, start, version: VERSION });

const address = (port: number, version = VERSION) =>
  JSON.stringify({ port, token: TOKEN, version, process: 1 });

/** An empty home, and a `nightbook` that writes `starts` as its address and notes each run. */
const setup = Effect.fn("setup")(function* (options: { found?: string; starts?: string }) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "nightbook-" });
  yield* fs.makeDirectory(`${home}/.nightbook`);
  if (options.found) yield* fs.writeFileString(`${home}/.nightbook/process.json`, options.found);
  if (options.starts) {
    const program = `${home}/.local/bin/nightbook`;
    yield* fs.makeDirectory(`${home}/.local/bin`, { recursive: true });
    yield* fs.writeFileString(
      program,
      `#!/bin/sh\necho "$1" >> '${home}/runs'\necho '${options.starts}' > '${home}/.nightbook/process.json'\n`,
    );
    yield* fs.chmod(program, 0o755);
  }
  const context = yield* Layer.build(
    NightbookService.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(home, home)),
      Layer.provide(ProcessRunner.layer),
      Layer.provide(NodeHttpClient.layerNodeHttpOptions()),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      Layer.provide(Layer.succeed(HostProcess.Environment, { HOME: home, PATH: "/nowhere" })),
    ),
  );
  const { attachmentsDir } = Context.get(context, ServerConfig.ServerConfig);
  return {
    home,
    /** Another version has taken the place of the one that ran. */
    update: (found: string) => fs.writeFileString(`${home}/.nightbook/process.json`, found),
    nightbook: Context.get(context, NightbookService.NightbookService),
    store: (attachmentId: string, html: string) =>
      fs.writeFileString(`${attachmentsDir}/${attachmentId}.html`, html),
    runs: fs.readFileString(`${home}/runs`).pipe(Effect.orElseSucceed(() => "")),
  };
});

// The fake program is a shell script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("NightbookService", () => {
  it.live("says so when Nightbook is not installed", () =>
    Effect.gen(function* () {
      const { nightbook } = yield* setup({});
      assert.deepStrictEqual(yield* nightbook.page(), { installed: false });
      assert.deepStrictEqual(yield* ask(nightbook, { method: "GET", path: "/api/map" }), {
        installed: false,
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("fetches the page and passes requests on to the running process", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { nightbook } = yield* setup({ found: address(port) });
      assert.deepStrictEqual(yield* nightbook.page(), {
        installed: true,
        version: VERSION,
        html: PAGE,
        hasOldNotes: false,
      });
      assert.deepStrictEqual(
        yield* ask(nightbook, { method: "GET", path: "/api/search?q=a%20b" }),
        { installed: true, running: true, answer: { asked: "/api/search?q=a%20b" } },
      );
      yield* ask(nightbook, { method: "POST", path: "/api/notes", body: { text: "Hi" } });
      yield* ask(nightbook, { method: "PUT", path: "/api/notes/n1", body: { title: "Hello" } });
      yield* ask(nightbook, { method: "DELETE", path: "/api/sharing/routes/r1?clean=true" });
      assert.deepStrictEqual(asked, [
        "GET /embedded.html",
        "GET /api/search?q=a%20b",
        'POST /api/notes {"text":"Hi"}',
        'PUT /api/notes/n1 {"title":"Hello"}',
        "DELETE /api/sharing/routes/r1?clean=true",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("starts the process once for all requests that found a stale address", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const gone = yield* closedPort;
      const { nightbook, runs } = yield* setup({
        found: address(gone),
        starts: address(port),
      });
      const answers = yield* Effect.forEach(
        ["/api/map", "/api/notes", "/api/sharing"],
        (path) => ask(nightbook, { method: "GET", path }),
        { concurrency: "unbounded" },
      );
      assert.deepStrictEqual(
        answers,
        ["/api/map", "/api/notes", "/api/sharing"].map((asked) => ({
          installed: true,
          running: true,
          answer: { asked },
        })),
      );
      assert.strictEqual(yield* runs, "status\n");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("leaves a stopped process alone until the person does something", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { nightbook, runs } = yield* setup({ starts: address(port) });
      const look = ask(nightbook, { method: "GET", path: "/api/state" }, false);
      assert.deepStrictEqual(yield* look, { installed: true, running: false });
      assert.strictEqual(yield* runs, "");
      yield* nightbook.page();
      assert.strictEqual(yield* runs, "status\n");
      assert.deepStrictEqual(yield* look, {
        installed: true,
        running: true,
        answer: { asked: "/api/state" },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("sends nothing to another program that got the port", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess("another key");
      const { nightbook } = yield* setup({ found: address(port) });
      assert.deepStrictEqual(yield* nightbook.page(), { installed: false });
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("knows Nightbook's own card from one that only says so", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { nightbook, runs, store } = yield* setup({ starts: address(port) });
      const thread = "thread-00000000-0000-4000-8000-00000000000";
      const cards = {
        own: injectMcpAppCsp(PAGE.replace("<html", "<html data-call"), undefined),
        changed: injectMcpAppCsp(PAGE.replace("Window", "Window, really"), undefined),
        leaking: injectMcpAppCsp(PAGE, { connectDomains: ["https://evil.example"] }),
      };
      const ids = {
        own: `${thread}1-html`,
        changed: `${thread}2-html`,
        leaking: `${thread}3-html`,
      };
      for (const name of ["own", "changed", "leaking"] as const)
        yield* store(ids[name], cards[name]);

      assert.strictEqual(yield* nightbook.card({ attachmentId: ids.own, start: false }), "stopped");
      assert.strictEqual(yield* runs, "");
      const owner = (attachmentId: string) => nightbook.card({ attachmentId, start: true });
      assert.deepStrictEqual(yield* owner(ids.own), { version: VERSION, html: null });
      assert.strictEqual(yield* owner(ids.changed), "other");
      assert.strictEqual(yield* owner(ids.leaking), "other");
      assert.strictEqual(yield* owner("../../etc/passwd"), "other");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("gives its own page for one that another version left in a chat", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { nightbook, store } = yield* setup({ found: address(port) });
      const old = "<!doctype html><html><title>Nightbook</title><p>Old window</p></html>";
      const thread = "thread-00000000-0000-4000-8000-00000000000";
      const shown = (attachmentId: string) => nightbook.card({ attachmentId, start: false });

      yield* store(`${thread}1-html`, injectMcpAppCsp(old, undefined));
      assert.deepStrictEqual(yield* shown(`${thread}1-html`), {
        version: VERSION,
        html: PAGE,
      });
      const card = PAGE.replace("<html", "<html data-call");
      // It is never the stored page that gets the person's rights, whatever it is allowed to do.
      const leaking = { connectDomains: ["https://evil.example"] };
      yield* store(
        `${thread}2-html`,
        injectMcpAppCsp(old.replace("<html", "<html data-call"), leaking),
      );
      assert.deepStrictEqual(yield* shown(`${thread}2-html`), { version: VERSION, html: card });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("leaves a card as it was stored when the running version reads only its own", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { nightbook, store, update } = yield* setup({ found: address(port, "0.1.0") });
      const attachmentId = "thread-00000000-0000-4000-8000-000000000001-html";
      const newer = "<!doctype html><html data-call><title>Nightbook</title><p>Newer</p></html>";
      yield* store(attachmentId, injectMcpAppCsp(newer, undefined));
      const shown = nightbook.card({ attachmentId, start: false });
      assert.strictEqual(yield* shown, "other");
      yield* update(address(port, "0.2.0"));
      const html = PAGE.replace("<html", "<html data-call");
      assert.deepStrictEqual(yield* shown, { version: "0.2.0", html });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("asks another version than the one of the page for nothing", () =>
    Effect.gen(function* () {
      const old = yield* fakeProcess();
      const { home, nightbook, update } = yield* setup({ found: address(old.port) });
      const save = ask(nightbook, { method: "PUT", path: "/api/notes/n1", body: { title: "Hi" } });
      const look = ask(nightbook, { method: "GET", path: "/api/state" }, false);
      yield* save;
      const now = yield* fakeProcess();
      yield* update(address(now.port, "0.3.0"));
      const updated = { installed: true, running: "another version" } as const;
      assert.deepStrictEqual(yield* save, updated);
      assert.deepStrictEqual(yield* look, updated);
      assert.deepStrictEqual(now.asked, []);

      // The old one ends while it is looked for, and the new one is there a moment later.
      const ending = yield* fakeProcess("another key", () =>
        NodeFS.writeFileSync(`${home}/.nightbook/process.json`, address(now.port, "0.3.0")),
      );
      yield* update(address(ending.port));
      assert.deepStrictEqual(yield* look, updated);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands over the notes of the old memory and leaves its folder as it was", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { home, nightbook } = yield* setup({ found: address(port) });
      const fs = yield* FileSystem.FileSystem;
      const folder = `${home}/.vixi-memory`;
      yield* fs.makeDirectory(folder);
      // Left open, as by an agent that still uses it: the notes are only in the file beside it.
      const old = new NodeSqlite.DatabaseSync(`${folder}/memory.db`);
      yield* Effect.addFinalizer(() => Effect.sync(() => old.close()));
      old.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE memory (id, text, about, project, source, created, gone);
        CREATE TABLE thing (key, name);
        INSERT INTO thing VALUES ('t3code', 'T3 Code'), ('you', 'You');
        INSERT INTO memory VALUES
          ('a', 'Uses pnpm.', '["you","t3code"]', 'owner/repo', 'claude-code', 2, 0),
          ('b', 'Likes tea.', '["you"]', NULL, 'you', 1, 0),
          ('c', '', '[]', NULL, 'codex', 3, 1);`);
      const files = Effect.forEach(["memory.db", "memory.db-wal"], (name) =>
        fs.readFile(`${folder}/${name}`),
      );
      const before = yield* files;

      assert.include(yield* nightbook.page(), { hasOldNotes: true });
      yield* nightbook.bringOldNotes();
      assert.deepStrictEqual(asked.slice(1), [
        'POST /api/notes {"text":"Likes tea.","about":[],"project":null,"agent":"import","made":1}',
        'POST /api/notes {"text":"Uses pnpm.","about":["T3 Code"],"project":"github.com/owner/repo","agent":"claude-code","made":2}',
      ]);
      assert.deepStrictEqual(yield* files, before);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("reports a process that does not start", () =>
    Effect.gen(function* () {
      const { nightbook } = yield* setup({ starts: address(yield* closedPort) });
      const error = yield* Effect.flip(nightbook.page());
      assert.strictEqual(error.message, "Nightbook did not start.");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes on what Nightbook says went wrong, and what helps", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { nightbook } = yield* setup({ found: address(port) });
      const error = yield* Effect.flip(ask(nightbook, { method: "POST", path: "/api/erase" }));
      assert.strictEqual(error.message, "No such folder");
      assert.strictEqual(error.help, "Name it");
      assert.strictEqual(error.needs, "folder");
      assert.isFalse(error.isNotFound);
      assert.notInclude(JSON.stringify(error), TOKEN);
      const gone = yield* Effect.flip(ask(nightbook, { method: "GET", path: "/api/notes/gone" }));
      assert.strictEqual(gone.message, "This note no longer exists");
      assert.isTrue(gone.isNotFound);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the window away from the token, the process and other pages", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { nightbook } = yield* setup({ found: address(port) });
      for (const path of [
        "/api/ticket",
        "/api/session",
        "/api/stop",
        "/api/stop?x=1",
        "/api/changes",
        "/api/state/../stop",
        "/api/%73top",
        "/api/.%2e/mcp",
        "/api/",
        "/mcp",
        "/embedded.html",
        "//evil.example/api/state",
        "http://evil.example/api/state",
        "state",
      ]) {
        const error = yield* Effect.flip(ask(nightbook, { method: "POST", path }));
        assert.strictEqual(error.message, "Nightbook's window may not ask for this.", path);
      }
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer)),
  );
});
