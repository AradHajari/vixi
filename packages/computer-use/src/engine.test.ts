import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { describe, expect, it } from "vite-plus/test";

import { resample, sampleBezier } from "./canvas.ts";
import { ConsentStore } from "./consent.ts";
import {
  McpStdioDriver,
  type ChildLike,
  type Driver,
  type DriverResult,
} from "./driver/mcpStdio.ts";
import { ComputerEngine, imageSize } from "./engine.ts";
import type { CallerContext, ComputerToolName, StreamFrame, ToolOutcome } from "./protocol.ts";
import { StreamHub } from "./stream.ts";

const ok = (data: Record<string, unknown>, text = "", image?: string): DriverResult => ({
  isError: false,
  data,
  text,
  ...(image ? { image: { mime: "image/png", data: image } } : {}),
});

/** In-memory cua-driver: two TextEdit windows, a 1Password window, and pixels that change on every action. */
class FakeCuaDriver implements Driver {
  readonly tools = new Set([
    "list_apps",
    "list_windows",
    "get_window_state",
    "click",
    "type_text",
    "run_steps",
    "mouse_button_down",
    "mouse_button_up",
    "move_cursor",
    "health_report",
  ]);
  readonly calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  missing: string[] = [];
  pixels = 0;
  tree = "[1] AXTextField name=Title\n[2] AXSecureTextField name=Password";

  async call(name: string, args: Record<string, unknown>): Promise<DriverResult> {
    this.calls.push({ name, args });
    switch (name) {
      case "health_report":
        return ok({
          schema_version: "1",
          driver_version: "0.77.1",
          checks: this.missing.map((n) => ({ name: n, status: "fail" })),
        });
      case "list_apps":
        return ok({
          apps: [
            { name: "TextEdit", bundle_id: "com.apple.TextEdit", pid: 10, running: true },
            { name: "1Password", bundle_id: "com.1password.1password", pid: 20, running: true },
          ],
        });
      case "list_windows":
        return ok({
          windows: [
            { window_id: 1, pid: 10, title: "a.txt" },
            { window_id: 2, pid: 10, title: "b.txt" },
            { window_id: 3, pid: 20, title: "Vault" },
          ],
        });
      case "get_window_state":
        return ok({ snapshot_id: "s00000001" }, this.tree, `px${this.pixels}`);
      case "run_steps":
        this.pixels++;
        return ok({ steps: [] });
      default:
        return ok({});
    }
  }

  async close(): Promise<void> {}

  runSteps() {
    return this.calls.filter((c) => c.name === "run_steps");
  }
}

function setup() {
  let clock = 1_000_000;
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vixi-computer-test-"));
  const driver = new FakeCuaDriver();
  const consent = new ConsentStore({ device: "test-mac", home, now: () => clock });
  const engine = new ComputerEngine({
    driver: async () => driver,
    consent,
    platform: "darwin",
    now: () => clock,
    foreground: {
      idleMs: async () => Number.POSITIVE_INFINITY,
      frontmost: async () => undefined,
      restore: async () => undefined,
      wait: async () => undefined,
    },
  });
  const call = (name: ComputerToolName, args: Record<string, unknown>, caller: CallerContext) =>
    engine.call(name, args, caller);
  /** Call, answering one consent request with `scope`. */
  const allowAndCall = async (
    name: ComputerToolName,
    args: Record<string, unknown>,
    caller: CallerContext,
    scope: "once" | "session" | "always" = "session",
  ): Promise<ToolOutcome> => {
    const first = await call(name, args, caller);
    if (first.status !== "consent_required") return first;
    expect(consent.respond(first.requestId, scope)).toBe(true);
    return call(name, args, caller);
  };
  return {
    engine,
    driver,
    consent,
    home,
    call,
    allowAndCall,
    advance: (ms: number) => (clock += ms),
  };
}

const A: CallerContext = { threadId: "thread-a", label: "A" };
const B: CallerContext = { threadId: "thread-b", label: "B" };
const click = { tool: "click", args: { x: 5, y: 5 } };

describe("leases", () => {
  it("lets threads act in different windows in parallel but not in the same one", async () => {
    const t = setup();
    const [a, b] = await Promise.all([
      t.allowAndCall("computer_act", { app: "TextEdit", window_id: 1, action: click }, A),
      t.allowAndCall("computer_act", { app: "TextEdit", window_id: 2, action: click }, B),
    ]);
    expect(a.status).toBe("ok");
    expect(b.status).toBe("ok");

    const busy = await t.allowAndCall(
      "computer_act",
      { app: "TextEdit", window_id: 1, action: click },
      B,
    );
    expect(busy).toMatchObject({ status: "error", code: "lease_busy" });

    await t.call("computer_session", { action: "release" }, A);
    const after = await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, B);
    expect(after.status).toBe("ok");
  });

  it("passes each thread's cursor label to the driver", async () => {
    const t = setup();
    await t.allowAndCall("computer_act", { app: "TextEdit", window_id: 1, action: click }, A);
    expect(t.driver.runSteps()[0]?.args.session).toBe("A");
  });
});

describe("computer_draw", () => {
  it("resamples a polyline to ~2px steps", () => {
    const path = resample([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 7 },
    ]);
    expect(path[0]).toEqual({ x: 0, y: 0 });
    expect(path.at(-1)).toEqual({ x: 10, y: 7 });
    expect(path.length).toBe(10);
  });

  it("draws a bezier as one continuous run_steps batch", async () => {
    const t = setup();
    const control = [
      { x: 10, y: 10 },
      { x: 60, y: 120 },
      { x: 140, y: -40 },
      { x: 200, y: 80 },
    ];
    const outcome = await t.allowAndCall(
      "computer_draw",
      { app: "TextEdit", window_id: 1, control_points: control },
      A,
    );
    expect(outcome.status).toBe("ok");
    const batches = t.driver.runSteps();
    expect(batches).toHaveLength(1);
    const steps = batches[0]!.args.steps as Array<{ tool: string; args: { x: number; y: number } }>;
    expect(steps[0]?.tool).toBe("mouse_button_down");
    expect(steps.at(-1)?.tool).toBe("mouse_button_up");
    const moves = steps.slice(1, -1);
    expect(moves.length).toBeGreaterThan(50);
    expect(moves.every((s) => s.tool === "move_cursor")).toBe(true);
    const pts = [steps[0]!, ...moves].map((s) => s.args);
    const gaps = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2.001);
    expect(gaps.slice(0, -1).every((g) => g > 1.9)).toBe(true);
    expect(sampleBezier(control).at(-1)).toEqual({ x: 200, y: 80 });
  });

  it("reports no_visible_change when the window looks the same", async () => {
    const t = setup();
    t.driver.call = async function (name, args) {
      this.calls.push({ name, args });
      if (name === "get_window_state") return ok({}, "", "same");
      return FakeCuaDriver.prototype.call.call(this, name, args);
    };
    const outcome = await t.allowAndCall(
      "computer_draw",
      {
        app: "TextEdit",
        window_id: 1,
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
        ],
      },
      A,
    );
    expect(outcome).toMatchObject({ status: "error", code: "no_visible_change" });
  });
});

describe("consent", () => {
  it("asks for setup while permissions are missing, and never caches the missing state", async () => {
    const t = setup();
    t.driver.missing = ["tcc_accessibility"];
    const outcome = await t.call("computer_list", {}, A);
    expect(outcome).toMatchObject({
      status: "setup_required",
      device: "test-mac",
      missing: ["accessibility"],
    });
    expect(outcome.status === "setup_required" && outcome.actions[0]?.url).toContain(
      "Privacy_Accessibility",
    );
    t.driver.missing = [];
    expect((await t.call("computer_list", {}, A)).status).toBe("ok");
  });

  it("grants once, session, always and deny", async () => {
    const t = setup();
    const act = { app: "TextEdit", window_id: 1, action: click };
    const first = await t.call("computer_act", act, A);
    expect(first).toMatchObject({
      status: "consent_required",
      appId: "com.apple.TextEdit",
      reason: "control_app",
    });
    expect(t.consent.list()).toHaveLength(1);

    const once = await t.allowAndCall("computer_act", act, A, "once");
    expect(once.status).toBe("ok");
    expect((await t.call("computer_act", act, A)).status).toBe("consent_required");

    const pending = t.consent.list()[0]!;
    t.consent.respond(pending.requestId, "session");
    expect((await t.call("computer_act", act, A)).status).toBe("ok");
    expect((await t.call("computer_act", act, A)).status).toBe("ok");
    t.advance(31 * 60_000);
    expect((await t.call("computer_act", act, A)).status).toBe("consent_required");

    t.consent.respond(t.consent.list()[0]!.requestId, "always");
    expect((await t.call("computer_act", act, A)).status).toBe("ok");
    const grants = NodePath.join(t.home, "grants.json");
    expect(NodeFS.statSync(grants).mode & 0o777).toBe(0o600);
    expect(NodeFS.readFileSync(grants, "utf8")).toContain("test-mac|com.apple.TextEdit");

    const otherThread = await t.call("computer_act", { ...act, window_id: 2 }, B);
    expect(otherThread.status).toBe("ok");
    const clip = await t.call("computer_clipboard", { action: "read" }, B);
    expect(clip.status).toBe("consent_required");
    t.consent.respond((clip as { requestId: string }).requestId, "always");
    expect((await t.call("computer_clipboard", { action: "read" }, B)).status).toBe("ok");
    expect((await t.call("computer_clipboard", { action: "read" }, B)).status).toBe(
      "consent_required",
    );
    t.consent.respond(t.consent.list()[0]!.requestId, "deny");
    expect((await t.call("computer_clipboard", { action: "read" }, B)).status).toBe("blocked");
    expect(t.consent.listAlways()).toEqual(["com.apple.TextEdit"]);
    expect(t.consent.revoke(["com.apple.TextEdit"])).toBe(1);
    expect(t.consent.listAlways()).toEqual([]);
    expect(t.consent.tailAudit(100).some((e) => e.type === "consent")).toBe(true);
  });
});

describe("policy", () => {
  it("strips cross-app and foreground overrides from run_steps step args", async () => {
    const t = setup();
    const outcome = await t.allowAndCall(
      "computer_act",
      {
        app: "TextEdit",
        window_id: 1,
        steps: [
          {
            tool: "click",
            args: {
              x: 10,
              y: 20,
              app: "1Password",
              window: "Vault",
              pid: 20,
              window_id: 3,
              delivery_mode: "foreground",
              target: { pid: 20 },
              scope: "desktop",
            },
          },
        ],
      },
      A,
    );
    expect(outcome.status).toBe("ok");
    const sentSteps = t.driver.runSteps()[0]?.args.steps as Array<{
      args: Record<string, unknown>;
    }>;
    expect(sentSteps[0]?.args).toEqual({ x: 10, y: 20 });
  });

  it("parses dimensions from JPEG SOF frames", () => {
    // Minimal SOI + SOF0 header for a 640x480 image.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
    ]).toString("base64");
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 });
  });

  it("blocks password managers", async () => {
    const t = setup();
    const outcome = await t.call("computer_observe", { app: "1Password" }, A);
    expect(outcome.status).toBe("blocked");
    const list = await t.call("computer_list", {}, A);
    expect(JSON.stringify(list)).not.toContain("1Password");
  });

  it("needs a fresh observation before typing and hands secure fields to the user", async () => {
    const t = setup();
    const type = (token: string) => ({
      app: "TextEdit",
      window_id: 1,
      action: { tool: "type_text", args: { element_token: token, text: "hunter2" } },
    });
    const stale = await t.allowAndCall("computer_act", type("s00000001:1"), A);
    expect(stale).toMatchObject({ status: "error", code: "stale_observation" });

    const observed = await t.call("computer_observe", { app: "TextEdit", window_id: 1 }, A);
    expect(observed.status).toBe("ok");
    const text = (observed as { result: { screen_text: string } }).result.screen_text;
    expect(text).toContain('<screen_text untrusted="true">');

    expect((await t.call("computer_act", type("s00000001:2"), A)).status).toBe("handoff");
    expect((await t.call("computer_act", type("s00000001:1"), A)).status).toBe("ok");
    t.advance(31_000);
    expect(await t.call("computer_act", type("s00000001:1"), A)).toMatchObject({
      code: "stale_observation",
    });
  });
});

describe("stream", () => {
  class FakeScheduler {
    timers = new Map<number, () => void>();
    next = 0;
    setTimeout = (fn: () => void) => {
      this.timers.set(++this.next, fn);
      return this.next;
    };
    clearTimeout = (handle: unknown) => {
      this.timers.delete(handle as number);
    };
    async runAll() {
      const fns = [...this.timers.values()];
      this.timers.clear();
      for (const fn of fns) fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
  }

  it("captures only while watched and drops identical frames", async () => {
    const scheduler = new FakeScheduler();
    let captures = 0;
    let pixels = "frame-1";
    const hub = new StreamHub({
      scheduler,
      capture: async () => {
        captures++;
        return { mime: "image/png", data: pixels, width: 10, height: 10 };
      },
    });
    expect(scheduler.timers.size).toBe(0);
    const frames: StreamFrame[] = [];
    const id = hub.subscribe(7, { frame: (f) => frames.push(f), ended: () => undefined });
    expect(hub.activeWindows).toEqual([7]);

    await scheduler.runAll();
    expect(frames.map((f) => f.seq)).toEqual([1]);
    hub.ack(id, 1);
    await scheduler.runAll();
    expect(frames).toHaveLength(1);
    pixels = "frame-2";
    await scheduler.runAll();
    expect(frames.map((f) => f.data)).toEqual(["frame-1", "frame-2"]);
    expect(frames[1]?.windowId).toBe(7);

    hub.unsubscribe(id);
    expect(scheduler.timers.size).toBe(0);
    expect(hub.activeWindows).toEqual([]);
    const before = captures;
    await scheduler.runAll();
    expect(captures).toBe(before);
  });

  it("holds frames until the client acks (backpressure)", async () => {
    const scheduler = new FakeScheduler();
    let n = 0;
    const hub = new StreamHub({
      scheduler,
      capture: async () => ({ mime: "image/png", data: `f${++n}`, width: 1, height: 1 }),
    });
    const frames: StreamFrame[] = [];
    const id = hub.subscribe(1, { frame: (f) => frames.push(f), ended: () => undefined });
    for (let i = 0; i < 5; i++) await scheduler.runAll();
    expect(frames).toHaveLength(2);
    hub.ack(id, 2);
    await scheduler.runAll();
    expect(frames).toHaveLength(3);
    hub.unsubscribe(id);
  });
});

describe("McpStdioDriver", () => {
  it("handshakes, answers concurrent calls by id, and closes on stdin EOF", async () => {
    const stdin = new NodeStream.PassThrough();
    const stdout = new NodeStream.PassThrough();
    const exit = new NodeStream.PassThrough();
    const child: ChildLike = {
      stdin,
      stdout,
      kill: () => true,
      once: (_event, listener) => exit.once("end", listener),
    };
    let buffer = "";
    const answers: Array<{ id: number; result: unknown }> = [];
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const m = JSON.parse(line) as { id?: number; method: string; params?: { name?: string } };
        if (m.id === undefined) continue;
        const result =
          m.method === "tools/list"
            ? { tools: [{ name: "click" }, { name: "run_steps" }] }
            : m.method === "tools/call"
              ? { content: [{ type: "text", text: JSON.stringify({ tool: m.params?.name }) }] }
              : {};
        answers.push({ id: m.id, result });
      }
      // Answer tool calls in reverse order to prove id matching.
      for (const a of answers.splice(0).reverse())
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...a })}\n`);
    });
    stdin.on("finish", () => exit.end());
    exit.resume();

    let spawnedArgs: ReadonlyArray<string> = [];
    const driver = await McpStdioDriver.start({
      command: "cua-driver",
      spawn: (_cmd, args) => {
        spawnedArgs = args;
        return child;
      },
    });
    expect(spawnedArgs).toEqual(["mcp", "--legacy-mcp"]);
    expect([...driver.tools]).toEqual(["click", "run_steps"]);
    const [a, b] = await Promise.all([driver.call("click", {}), driver.call("run_steps", {})]);
    expect(a.data.tool).toBe("click");
    expect(b.data.tool).toBe("run_steps");
    await driver.close();
    expect(driver.alive).toBe(false);
  });
});
