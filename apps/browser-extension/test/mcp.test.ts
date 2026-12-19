import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { WebSocket } from "ws";
import { createServer } from "../src/mcp/server";
import { resolveTarget } from "../src/mcp/tools";

type Json = Record<string, any>;

let home: string;
let srv: ReturnType<typeof createServer>;
let sockets: WebSocket[] = [];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "vixi-mcp-"));
  srv = createServer({ env: { VIXI_CHROME_HOME: home }, port: 0, distPath: "/x/dist" });
  await srv.bridge.start();
});

afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets = [];
  await srv.bridge.close();
  rmSync(home, { recursive: true, force: true });
});

let ids = 0;
const callTool = async (name: string, args: Json = {}) =>
  (await srv.handle({
    jsonrpc: "2.0",
    id: ++ids,
    method: "tools/call",
    params: { name, arguments: args },
  }))!.result as { content: Json[]; isError?: boolean };

const pair = async (code: string) =>
  fetch(`${srv.bridge.origin}/api/browser-extension/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      label: "Chrome on macOS",
      browser: "chrome",
      extensionVersion: "1.0.0",
    }),
  });

const mintCode = async () =>
  JSON.parse((await callTool("chrome_connect")).content[0]!.text).code as string;

/** A fake extension: registers, publishes tabs and answers tool.invoke with `answer`. */
const connectExtension = (token: string, answer: (p: Json) => Json) =>
  new Promise<{ ws: WebSocket; invokes: Json[]; closed: Promise<number> }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.bridge.port}/ws/browser-extension`, [
      "vixi-browser",
      token,
    ]);
    sockets.push(ws);
    const invokes: Json[] = [];
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("error", reject);
    ws.on("unexpected-response", () => reject(new Error("unexpected response")));
    ws.on("open", () => {
      expect(ws.protocol).toBe("vixi-browser");
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "b1",
          method: "node.register",
          params: {
            deviceId: "x",
            label: "Work Chrome",
            browser: "chrome",
            extensionVersion: "1.2.3",
            tools: ["browser.snapshot"],
          },
        }),
      );
    });
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Json;
      if (m.id === "b1") {
        expect(m.result).toEqual({ ok: true });
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "tabs.update",
            params: {
              tabs: [{ tabId: 7, title: "Docs", url: "https://docs.example/", active: true }],
            },
          }),
        );
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: "b2", method: "node.ping", params: {} }));
      } else if (m.id === "b2") {
        expect(m.result).toEqual({ ok: true });
        resolve({ ws, invokes, closed });
      } else if (m.method === "tool.invoke") {
        invokes.push(m.params);
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: m.id,
            result: { call_id: m.params.call_id, ...answer(m.params) },
          }),
        );
      }
    });
    closed.then((code) => reject(new Error(`closed ${code}`)));
  });

describe("vixi-chrome MCP bridge", () => {
  it("pairs once, connects the extension and round-trips chrome_snapshot", async () => {
    const code = await mintCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const page = await (await fetch(`${srv.bridge.origin}/pair?code=${code}`)).text();
    expect(page).toContain('name="vixi-browser-pair"');
    expect(page).toContain(`&quot;server&quot;:&quot;${srv.bridge.origin}&quot;`);

    const res = await pair(code.toLowerCase().replace("-", ""));
    expect(res.status).toBe(200);
    const { deviceId, token } = (await res.json()) as { deviceId: string; token: string };
    expect((await pair(code)).status).toBe(403);

    const stored = srv.store.read();
    expect(stored.defaultDeviceId).toBe(deviceId);
    expect(stored.devices[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(statSync(join(home, "tokens.json")).mode & 0o777).toBe(0o600);

    const ext = await connectExtension(token, (p) =>
      p.tool === "browser.snapshot"
        ? {
            ok: true,
            result: { url: "https://docs.example/", snapshot: "- button [ref=e1]" },
            truncated: false,
          }
        : {
            ok: false,
            result: { error: { code: "no_tab", message: "no tab 99" } },
            truncated: false,
          },
    );

    const snap = await callTool("chrome_snapshot", { tab: "docs", interactiveOnly: true });
    expect(snap.isError).toBeUndefined();
    expect(snap.content[0]!.text).toContain("- button [ref=e1]");
    expect(ext.invokes[0]).toMatchObject({
      tool: "browser.snapshot",
      args: { tab: 7, interactiveOnly: true },
      timeout_s: 60,
    });

    const failed = await callTool("chrome_evaluate", { expression: "1", tab: 99 });
    expect(failed).toEqual({
      content: [{ type: "text", text: "no_tab: no tab 99" }],
      isError: true,
    });

    const status = JSON.parse((await callTool("chrome_status")).content[0]!.text);
    expect(status.devices[0]).toMatchObject({
      label: "Work Chrome",
      online: true,
      default: true,
      extensionVersion: "1.2.3",
    });
  });

  it("closes a bad token with 4401 and replaces an older connection with 4409", async () => {
    const bad = new WebSocket(`ws://127.0.0.1:${srv.bridge.port}/ws/browser-extension`, [
      "vixi-browser",
      "nope",
    ]);
    sockets.push(bad);
    expect(await new Promise((r) => bad.on("close", (c) => r(c)))).toBe(4401);

    const res = await pair(await mintCode());
    const { token } = (await res.json()) as { token: string };
    const first = await connectExtension(token, () => ({
      ok: true,
      result: null,
      truncated: false,
    }));
    const firstClose = new Promise((r) => first.ws.on("close", (c) => r(c)));
    await connectExtension(token, () => ({ ok: true, result: null, truncated: false }));
    expect(await firstClose).toBe(4409);
  });

  it("asks for chrome_connect when nothing is paired and locks codes after 10 bad tries", async () => {
    const r = await callTool("chrome_tabs");
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("chrome_connect");

    const code = await mintCode();
    for (let i = 0; i < 10; i++) expect((await pair("AAAA-AAAA")).status).toBe(403);
    expect((await pair(code)).status).toBe(403);
  });

  it("routes to the explicit, default, or only online browser and follows a tab", () => {
    const dev = (deviceId: string, online: boolean, tabs: Array<[number, string]> = []) => ({
      deviceId,
      label: deviceId,
      browser: "chrome",
      pairedAt: "",
      online,
      tabs: tabs.map(([tabId, url]) => ({ tabId, url, title: "", active: false })),
    });
    const devices = [
      dev("a", true, [[1, "https://a.test"]]),
      dev("b", true, [[2, "https://b.test"]]),
      dev("c", false),
    ];
    expect(resolveTarget({ devices, defaultDeviceId: "a" })).toEqual({ deviceId: "a" });
    expect(resolveTarget({ devices, defaultDeviceId: "a", tab: "b.test" })).toEqual({
      deviceId: "b",
      tabId: 2,
    });
    expect(resolveTarget({ devices, defaultDeviceId: "c" })).toHaveProperty("error");
    expect(resolveTarget({ devices, defaultDeviceId: null, deviceId: "c" })).toHaveProperty(
      "error",
    );
    expect(resolveTarget({ devices: devices.slice(1), defaultDeviceId: "c" })).toEqual({
      deviceId: "b",
    });
  });
});

const cli = fileURLToPath(new URL("../dist-mcp/cli.mjs", import.meta.url));

describe.skipIf(!existsSync(cli))("built cli.mjs", () => {
  it("answers initialize and tools/list over stdio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vixi-mcp-cli-"));
    const child = spawn(process.execPath, [cli], {
      env: { ...process.env, VIXI_CHROME_HOME: dir, VIXI_CHROME_PORT: "0" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const lines: Json[] = [];
      const got = new Promise<void>((resolve) => {
        let buf = "";
        child.stdout.on("data", (c: Buffer) => {
          buf += c.toString();
          for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
            lines.push(JSON.parse(buf.slice(0, i)));
            if (lines.length === 2) resolve();
          }
        });
      });
      child.stdin.write(
        [
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "1999-01-01", capabilities: {} },
          },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/list" },
        ]
          .map((m) => JSON.stringify(m) + "\n")
          .join(""),
      );
      await got;
      const byId = Object.fromEntries(lines.map((l) => [l.id, l.result]));
      expect(byId[1]).toMatchObject({
        protocolVersion: "2025-06-18",
        serverInfo: { name: "vixi-chrome" },
      });
      expect(byId[2].tools.map((t: Json) => t.name)).toContain("chrome_snapshot");
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
