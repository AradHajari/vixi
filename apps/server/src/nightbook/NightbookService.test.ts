// oxlint-disable effecttsgo/node-builtin-import -- the fake Nightbook is a plain node:http server the service reaches over a real socket
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as ProcessRunner from "../processRunner.ts";
import * as NightbookService from "./NightbookService.ts";

const TOKEN = "the-token";
const testLayer = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

/** Nightbook's background process, as far as this server sees it. */
const fakeProcess = (key = TOKEN) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const asked: Array<string> = [];
      const server = NodeHttp.createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const url = new URL(request.url ?? "", "http://nightbook");
        if (url.pathname === "/api/hello") {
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
        else if (request.url === "/embedded.html") response.end("<!doctype html><p>Window</p>");
        else if (request.url === "/api/erase")
          json(400, { error: "No such folder", help: "Name it", needs: "folder" });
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

const address = (port: number) => JSON.stringify({ port, token: TOKEN });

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
      Layer.provide(ProcessRunner.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      Layer.provide(Layer.succeed(HostProcess.Environment, { HOME: home, PATH: "/nowhere" })),
    ),
  );
  return {
    nightbook: yield* NightbookService.NightbookService.pipe(Effect.provide(context)),
    runs: fs.readFileString(`${home}/runs`).pipe(Effect.orElseSucceed(() => "")),
  };
});

// The fake program is a shell script.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("NightbookService", () => {
  it.live("says so when Nightbook is not installed", () =>
    Effect.gen(function* () {
      const { nightbook } = yield* setup({});
      assert.deepStrictEqual(yield* nightbook.page(), { installed: false });
      assert.deepStrictEqual(yield* nightbook.request({ method: "GET", path: "/api/map" }), {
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
        html: "<!doctype html><p>Window</p>",
      });
      assert.deepStrictEqual(
        yield* nightbook.request({ method: "GET", path: "/api/search?q=a%20b" }),
        { installed: true, running: true, answer: { asked: "/api/search?q=a%20b" } },
      );
      yield* nightbook.request({ method: "POST", path: "/api/notes", body: { text: "Hi" } });
      yield* nightbook.request({ method: "DELETE", path: "/api/sharing/routes/r1?clean=true" });
      assert.deepStrictEqual(asked, [
        "GET /embedded.html",
        "GET /api/search?q=a%20b",
        'POST /api/notes {"text":"Hi"}',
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
        (path) => nightbook.request({ method: "GET", path }),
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
      const look = nightbook.request({ method: "GET", path: "/api/state" });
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
      const error = yield* Effect.flip(nightbook.request({ method: "POST", path: "/api/erase" }));
      assert.strictEqual(error.message, "No such folder");
      assert.strictEqual(error.help, "Name it");
      assert.strictEqual(error.needs, "folder");
      assert.notInclude(JSON.stringify(error), TOKEN);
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
        const error = yield* Effect.flip(nightbook.request({ method: "POST", path }));
        assert.strictEqual(error.message, "Nightbook's window may not ask for this.", path);
      }
      assert.deepStrictEqual(asked, []);
    }).pipe(Effect.provide(testLayer)),
  );
});
