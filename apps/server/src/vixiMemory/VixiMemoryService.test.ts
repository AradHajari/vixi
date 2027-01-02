// oxlint-disable effecttsgo/node-builtin-import -- the fake Vixi Memory is a plain node:http server the service reaches over a real socket
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { VixiMemoryRequest } from "@t3tools/contracts";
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
import * as VixiMemoryService from "./VixiMemoryService.ts";

const TOKEN = "the-token";
const VERSION = "0.3.0";
const PAGE =
  "<!doctype html><html><p>Window</p><script>read('ui://vixi-memory/api/')</script></html>";
/** As a client gets it: one from before Vixi Memory had its name knows only this address. */
const SHOWN = PAGE.replace("ui://vixi-memory", "ui://nightbook");
const testLayer = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

/** Vixi Memory's background process, as far as this server sees it. */
const fakeProcess = (key = TOKEN, onHello = () => {}, page = PAGE) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const asked: Array<string> = [];
      const server = NodeHttp.createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const url = new URL(request.url ?? "", "http://vixi-memory");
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
        else if (request.url === "/embedded.html") response.end(page);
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

const address = (port: number, version = VERSION) =>
  JSON.stringify({ port, token: TOKEN, version, process: 1 });

const NOW = { command: "vixi-memory", folder: ".vixi/memory", says: "vixi-memory 0.3.0" };
const NIGHTBOOK = { command: "nightbook", folder: ".nightbook", says: "nightbook 0.2.1" };
const PROGRAMS = [
  [NOW, VERSION],
  [NIGHTBOOK, "0.2.1"],
] as const;

/** A program that says this of its version, and does this when it is told anything else. */
const install = Effect.fn("install")(function* (file: string, says: string, does: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  const script = `#!/bin/sh\nif [ "$1" = --version ]; then echo '${says}'; exit; fi\n${does}\n`;
  yield* fs.writeFileString(file, script);
  yield* fs.chmod(file, 0o755);
});

/** A program that does not say what it is. */
const silence = Effect.fn("silence")(function* (file: string) {
  yield* install(file, "", "");
  yield* (yield* FileSystem.FileSystem).writeFileString(file, "#!/nowhere/sh\n");
});

/** An empty home, and a program that writes `starts` as its address and notes each run. */
const setup = Effect.fn("setup")(function* (options: {
  found?: string;
  starts?: string;
  program?: typeof NOW;
  /** Where the program is, if not where its installer puts it. */
  at?: string | undefined;
  env?: Record<string, string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "vixi-memory-" }));
  const { command, folder, says } = options.program ?? NOW;
  const file = `${home}/${folder}/process.json`;
  yield* fs.makeDirectory(`${home}/${folder}`, { recursive: true });
  if (options.found) yield* fs.writeFileString(file, options.found);
  if (options.starts) {
    yield* install(
      options.at ?? `${home}/.local/bin/${command}`,
      says,
      `echo "$1" >> '${home}/runs'\necho '${options.starts}' > '${file}'`,
    );
  }
  const context = yield* Layer.build(
    VixiMemoryService.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(home, home)),
      Layer.provide(ProcessRunner.layer),
      Layer.provide(NodeHttpClient.layerNodeHttpOptions()),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      Layer.provide(
        Layer.succeed(HostProcess.Environment, {
          HOME: home,
          PATH: "/nowhere",
          ...options.env,
        }),
      ),
    ),
  );
  const { attachmentsDir } = Context.get(context, ServerConfig.ServerConfig);
  const memory = Context.get(context, VixiMemoryService.VixiMemoryService);
  /** What the pages of this version are known by. */
  const id = (version = VERSION) => `${version} ${home}/${folder}`;
  return {
    home,
    id,
    memory,
    ask: (request: VixiMemoryRequest, start = true, version = id()) =>
      memory.request({ ...request, start, version }),
    /** Another version has taken the place of the one that ran. */
    update: (found: string) => fs.writeFileString(file, found),
    store: (attachmentId: string, html: string) =>
      fs.writeFileString(`${attachmentsDir}/${attachmentId}.html`, html),
    runs: fs.readFileString(`${home}/runs`).pipe(Effect.orElseSucceed(() => "")),
  };
});

// The fake program is a shell script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("VixiMemoryService", () => {
  it.live("says so when Vixi Memory is not installed", () =>
    Effect.gen(function* () {
      const { ask, memory } = yield* setup({});
      assert.deepStrictEqual(yield* memory.page(), { installed: false });
      assert.deepStrictEqual(yield* ask({ method: "GET", path: "/api/map" }), {
        installed: false,
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("fetches the page and passes requests on to the running process", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { ask, id, memory } = yield* setup({ found: address(port) });
      assert.deepStrictEqual(yield* memory.page(), {
        installed: true,
        version: id(),
        html: SHOWN,
        isNightbook: false,
        hasOldNotes: false,
      });
      assert.deepStrictEqual(yield* ask({ method: "GET", path: "/api/search?q=a%20b" }), {
        installed: true,
        running: true,
        answer: { asked: "/api/search?q=a%20b" },
      });
      yield* ask({ method: "POST", path: "/api/notes", body: { text: "Hi" } });
      yield* ask({ method: "PUT", path: "/api/notes/n1", body: { title: "Hello" } });
      yield* ask({ method: "DELETE", path: "/api/sharing/routes/r1?clean=true" });
      assert.deepStrictEqual(asked, [
        "GET /embedded.html",
        "GET /api/search?q=a%20b",
        'POST /api/notes {"text":"Hi"}',
        'PUT /api/notes/n1 {"title":"Hello"}',
        "DELETE /api/sharing/routes/r1?clean=true",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("works with Nightbook, as the program was called before, until it is updated", () =>
    Effect.gen(function* () {
      const old = yield* fakeProcess();
      const starts = address(old.port, "0.2.1");
      const { ask, home, id, memory, runs } = yield* setup({ starts, program: NIGHTBOOK });
      const page = yield* memory.page();
      assert.strictEqual(yield* runs, "status\n");
      assert.include(page, { version: id("0.2.1"), isNightbook: true });
      const read = { method: "GET", path: "/api/map" } as const;
      assert.deepStrictEqual(yield* ask(read, false, id("0.2.1")), {
        installed: true,
        running: true,
        answer: { asked: "/api/map" },
      });

      // The update works in the new folder. What the old process wrote can still be there.
      const now = yield* fakeProcess();
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(`${home}/.vixi/memory`, { recursive: true });
      yield* fs.writeFileString(`${home}/.vixi/memory/process.json`, address(now.port));
      assert.include(yield* memory.page(), {
        version: `${VERSION} ${home}/.vixi/memory`,
        isNightbook: false,
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("looks only in the folder that the person chose", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const fs = yield* FileSystem.FileSystem;
      const chosen = yield* fs.makeTempDirectoryScoped({ prefix: "vixi-memory-" });
      for (const name of ["VIXI_MEMORY_HOME", "NIGHTBOOK_HOME"]) {
        const { memory } = yield* setup({ found: address(port), env: { [name]: chosen } });
        assert.deepStrictEqual(yield* memory.page(), { installed: false });
      }
      yield* fs.writeFileString(`${chosen}/process.json`, address(port));
      const { memory } = yield* setup({ env: { NIGHTBOOK_HOME: chosen } });
      assert.include(yield* memory.page(), { installed: true });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("starts Nightbook where it keeps its memory, whatever folder Vixi Memory would use", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const fs = yield* FileSystem.FileSystem;
      const chosen = yield* fs.makeTempDirectoryScoped({ prefix: "vixi-memory-" });
      const env = { VIXI_MEMORY_HOME: yield* fs.realPath(chosen) };
      const starts = address(port, "0.2.1");
      const { home, id, memory } = yield* setup({ starts, program: NIGHTBOOK, env });
      assert.include(yield* memory.page(), { version: id("0.2.1") });

      // Once Vixi Memory is there, the folder that the person chose counts.
      const now = yield* fakeProcess();
      const file = `${env.VIXI_MEMORY_HOME}/process.json`;
      yield* install(
        `${home}/.local/bin/vixi-memory`,
        NOW.says,
        `echo '${address(now.port)}' > '${file}'`,
      );
      assert.include(yield* memory.page(), { version: `${VERSION} ${env.VIXI_MEMORY_HOME}` });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("starts no other program that has the same name", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const fs = yield* FileSystem.FileSystem;
      const other = yield* fs.makeTempDirectoryScoped({ prefix: "other-" });
      for (const command of ["vixi-memory", "nightbook"])
        yield* install(`${other}/${command}`, "2.0.0", `echo "$1" >> '${other}/runs'`);
      for (const [program, version] of PROGRAMS) {
        // Where its installer puts it, and then behind the other one in the `PATH`.
        for (const isOnPath of [false, true]) {
          const place = yield* fs.makeTempDirectoryScoped({ prefix: "place-" });
          const { id, memory } = yield* setup({
            starts: address(port, version),
            program,
            at: isOnPath ? `${place}/${program.command}` : undefined,
            env: { PATH: `${other}:${place}` },
          });
          assert.include(yield* memory.page(), { version: id(version) });
        }
      }
      const { memory } = yield* setup({ env: { PATH: other } });
      assert.deepStrictEqual(yield* memory.page(), { installed: false });
      assert.isFalse(yield* fs.exists(`${other}/runs`));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("finds a program where the person put it", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const fs = yield* FileSystem.FileSystem;
      const place = yield* fs.makeTempDirectoryScoped({ prefix: "place-" });
      for (const [program, version] of PROGRAMS) {
        const at = `${place}/${program.command}`;
        for (const env of [
          { VIXI_MEMORY_BIN: at },
          { NIGHTBOOK_BIN: at },
          { VIXI_MEMORY_FOLDER: place },
          { NIGHTBOOK_FOLDER: place },
        ]) {
          const { id, memory } = yield* setup({ starts: address(port, version), program, at, env });
          assert.include(yield* memory.page(), { version: id(version) }, JSON.stringify(env));
        }
        yield* fs.remove(at);
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("starts the process once for all requests that found a stale address", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const gone = yield* closedPort;
      const { ask, runs } = yield* setup({
        found: address(gone),
        starts: address(port),
      });
      const answers = yield* Effect.forEach(
        ["/api/map", "/api/notes", "/api/sharing"],
        (path) => ask({ method: "GET", path }),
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
      const { ask, memory, runs } = yield* setup({ starts: address(port) });
      const look = ask({ method: "GET", path: "/api/state" }, false);
      assert.deepStrictEqual(yield* look, { installed: true, running: false });
      assert.strictEqual(yield* runs, "");
      yield* memory.page();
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
      const { memory } = yield* setup({ found: address(port) });
      assert.deepStrictEqual(yield* memory.page(), { installed: false });
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("knows Vixi Memory's own card from one that only says so", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { id, memory, runs, store } = yield* setup({ starts: address(port) });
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

      assert.strictEqual(yield* memory.card({ attachmentId: ids.own, start: false }), "stopped");
      assert.strictEqual(yield* runs, "");
      const owner = (attachmentId: string) =>
        memory.card({ attachmentId, start: true, knowsVixiMemory: true });
      assert.deepStrictEqual(yield* owner(ids.own), { version: id(), html: null });
      assert.strictEqual(yield* owner(ids.changed), "other");
      assert.strictEqual(yield* owner(ids.leaking), "other");
      assert.strictEqual(yield* owner("../../etc/passwd"), "other");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("gives its own page for one that another version left in a chat", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { id, memory, store } = yield* setup({ found: address(port) });
      const old = "<!doctype html><html><title>Vixi Memory</title><p>Old window</p></html>";
      const nightbook = old.replace("Vixi Memory", "Nightbook");
      const thread = "thread-00000000-0000-4000-8000-00000000000";
      const shown = (attachmentId: string) => memory.card({ attachmentId, start: false });

      for (const page of [old, nightbook]) {
        yield* store(`${thread}1-html`, injectMcpAppCsp(page, undefined));
        assert.deepStrictEqual(yield* shown(`${thread}1-html`), { version: id(), html: SHOWN });
      }
      const card = SHOWN.replace("<html", "<html data-call");
      // It is never the stored page that gets the person's rights, whatever it is allowed to do.
      const leaking = { connectDomains: ["https://evil.example"] };
      yield* store(
        `${thread}2-html`,
        injectMcpAppCsp(old.replace("<html", "<html data-call"), leaking),
      );
      assert.deepStrictEqual(yield* shown(`${thread}2-html`), { version: id(), html: card });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("leaves a card as it was stored when the running version reads only its own", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { id, memory, store, update } = yield* setup({ found: address(port, "0.1.0") });
      const attachmentId = "thread-00000000-0000-4000-8000-000000000001-html";
      const html = SHOWN.replace("<html", "<html data-call");
      const shown = memory.card({ attachmentId, start: false });
      const nightbook = "<!doctype html><html data-call><title>Nightbook</title></html>";
      yield* store(attachmentId, injectMcpAppCsp(nightbook, undefined));
      assert.strictEqual(yield* shown, "other");
      yield* update(address(port, "0.2.0"));
      assert.deepStrictEqual(yield* shown, { version: id("0.2.0"), html });
      // Nightbook does not read what was stored since the program is called Vixi Memory.
      const now = nightbook.replace("Nightbook", "Vixi Memory");
      yield* store(attachmentId, injectMcpAppCsp(now, undefined));
      assert.strictEqual(yield* shown, "other");
      yield* update(address(port));
      assert.deepStrictEqual(yield* shown, { version: id(), html });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("asks another version than the one of the page for nothing", () =>
    Effect.gen(function* () {
      const old = yield* fakeProcess();
      const { ask, home, update } = yield* setup({ found: address(old.port) });
      const save = ask({ method: "PUT", path: "/api/notes/n1", body: { title: "Hi" } });
      const look = ask({ method: "GET", path: "/api/state" }, false);
      yield* save;
      const now = yield* fakeProcess();
      yield* update(address(now.port, "0.4.0"));
      const updated = { installed: true, running: "another version" } as const;
      assert.deepStrictEqual(yield* save, updated);
      assert.deepStrictEqual(yield* look, updated);
      assert.deepStrictEqual(now.asked, []);

      // The old one ends while it is looked for, and the new one is there a few looks later.
      let looks = 0;
      const ending = yield* fakeProcess("another key", () => {
        looks += 1;
        if (looks === 3)
          NodeFS.writeFileSync(`${home}/.vixi/memory/process.json`, address(now.port, "0.4.0"));
      });
      yield* update(address(ending.port));
      assert.deepStrictEqual(yield* look, updated);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live.each([
    ["where Nightbook works", true, VERSION],
    ["where Nightbook works, and is that", true, "0.2.1"],
    ["where Vixi Memory looks second", false, VERSION],
  ] as const)("asks no other memory than that of the page: %s", ([, isChosen, otherVersion]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const own = yield* fakeProcess();
      const other = yield* fakeProcess();
      const chosen = yield* fs.makeTempDirectoryScoped({ prefix: "vixi-memory-" });
      const { ask, home, memory, store } = yield* setup({
        found: address(other.port, otherVersion),
        starts: address(other.port, otherVersion),
        program: NIGHTBOOK,
        ...(isChosen ? { env: { VIXI_MEMORY_HOME: chosen } } : {}),
      });
      const folder = isChosen ? chosen : `${home}/.vixi/memory`;
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(`${folder}/process.json`, address(own.port));
      const page = yield* memory.page();
      if (!page.installed) return assert.fail("It is installed");
      const save = ask({ method: "POST", path: "/api/notes", body: {} }, true, page.version);
      const look = ask({ method: "GET", path: "/api/state" }, false, page.version);

      // It stops, and its program does not say for a moment what it is.
      yield* fs.remove(`${folder}/process.json`);
      yield* silence(`${home}/.local/bin/vixi-memory`);
      assert.strictEqual((yield* Effect.flip(save)).message, "Vixi Memory did not start.");
      if (isChosen) {
        assert.deepStrictEqual(yield* look, { installed: true, running: false });
        const attachmentId = "thread-00000000-0000-4000-8000-000000000001-html";
        yield* store(attachmentId, injectMcpAppCsp(PAGE, undefined));
        assert.strictEqual(yield* memory.card({ attachmentId, start: false }), "stopped");
        for (const start of [memory.page(), memory.bringOldNotes({})])
          assert.strictEqual((yield* Effect.flip(start)).message, "Vixi Memory did not start.");
      }
      assert.deepStrictEqual(other.asked, []);

      yield* fs.writeFileString(`${folder}/process.json`, address(own.port));
      assert.include(yield* save, { running: true });
      assert.deepStrictEqual(own.asked, ["GET /embedded.html", "POST /api/notes {}"]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("stays with a running Nightbook while another program does not say what it is", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { port } = yield* fakeProcess();
      const { ask, home, id, memory } = yield* setup({
        found: address(port, "0.2.1"),
        starts: address(port, "0.2.1"),
        program: NIGHTBOOK,
        env: { VIXI_MEMORY_HOME: yield* fs.makeTempDirectoryScoped({ prefix: "vixi-memory-" }) },
      });
      const version = id("0.2.1");
      assert.include(yield* memory.page(), { version });
      yield* silence(`${home}/.local/bin/vixi-memory`);
      const save = { method: "POST", path: "/api/notes" } as const;
      assert.include(yield* ask(save, true, version), { running: true });
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("gives each client a card that asks only for what this client passes on", () =>
    Effect.gen(function* () {
      const nightbook =
        "<!doctype html><html><title>Nightbook</title><script>read('ui://nightbook/api/')</script></html>";
      const forOld = nightbook.replace("Nightbook", "Vixi Memory");
      const now = forOld.replace("ui://nightbook", "ui://vixi-memory");
      const attachmentId = "thread-00000000-0000-4000-8000-000000000001-html";
      for (const [runs, stored, client, shown] of [
        ["0.2.1", nightbook, "old", nightbook],
        ["0.2.1", nightbook, "new", nightbook],
        // Nightbook cannot read what came after it, so that stays with its agent.
        ["0.2.1", now, "old", "other"],
        ["0.2.1", now, "new", "other"],
        [VERSION, nightbook, "old", forOld],
        [VERSION, nightbook, "new", now],
        [VERSION, now, "old", forOld],
        [VERSION, now, "new", now],
      ] as const) {
        const { port } = yield* fakeProcess(TOKEN, undefined, runs === VERSION ? now : nightbook);
        const { memory, store } = yield* setup({ found: address(port, runs) });
        for (const tag of ["<html", "<html data-call"]) {
          yield* store(attachmentId, injectMcpAppCsp(stored.replace("<html", tag), undefined));
          const card = yield* memory.card({
            attachmentId,
            start: false,
            ...(client === "new" ? { knowsVixiMemory: true } : {}),
          });
          assert.strictEqual(
            typeof card === "string" ? card : card.html,
            // What the chat has already is not sent again.
            shown === stored ? null : shown.replace("<html", tag),
            `${runs} runs, a ${client} client shows ${tag} of ${stored}`,
          );
        }
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("hands over the notes of the old memory and leaves its folder as it was", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { home, id, memory } = yield* setup({ found: address(port) });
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

      assert.include(yield* memory.page(), { hasOldNotes: true });
      const isUpdated = yield* Effect.flip(memory.bringOldNotes({ version: id("0.2.1") }));
      assert.strictEqual(isUpdated.message, "Vixi Memory was updated.");
      yield* memory.bringOldNotes({ version: id() });
      assert.deepStrictEqual(asked.slice(1), [
        'POST /api/notes {"text":"Likes tea.","about":[],"project":null,"agent":"import","made":1}',
        'POST /api/notes {"text":"Uses pnpm.","about":["T3 Code"],"project":"github.com/owner/repo","agent":"claude-code","made":2}',
      ]);
      assert.deepStrictEqual(yield* files, before);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("reports a process that does not start", () =>
    Effect.gen(function* () {
      const { memory } = yield* setup({ starts: address(yield* closedPort) });
      const error = yield* Effect.flip(memory.page());
      assert.strictEqual(error.message, "Vixi Memory did not start.");
      assert.strictEqual(error.help, "Run vixi-memory status in a terminal to see why.");
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("passes on what Vixi Memory says went wrong, and what helps", () =>
    Effect.gen(function* () {
      const { port } = yield* fakeProcess();
      const { ask } = yield* setup({ found: address(port) });
      const error = yield* Effect.flip(ask({ method: "POST", path: "/api/erase" }));
      assert.strictEqual(error.message, "No such folder");
      assert.strictEqual(error.help, "Name it");
      assert.strictEqual(error.needs, "folder");
      assert.isFalse(error.isNotFound);
      assert.notInclude(JSON.stringify(error), TOKEN);
      const gone = yield* Effect.flip(ask({ method: "GET", path: "/api/notes/gone" }));
      assert.strictEqual(gone.message, "This note no longer exists");
      assert.isTrue(gone.isNotFound);
    }).pipe(Effect.provide(testLayer)),
  );

  it.live("keeps the window away from the token, the process and other pages", () =>
    Effect.gen(function* () {
      const { port, asked } = yield* fakeProcess();
      const { ask } = yield* setup({ found: address(port) });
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
        const error = yield* Effect.flip(ask({ method: "POST", path }));
        assert.strictEqual(error.message, "Vixi Memory's window may not ask for this.", path);
      }
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer)),
  );
});
