import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { describe, expect, it } from "vite-plus/test";

import { resample, sampleBezier } from "./canvas.ts";
import { ConsentStore } from "./consent.ts";
import {
  BRANDED_MAC_APP_NAME,
  ensureBrandedMacApp,
  ensureMacDaemon,
  patchMacInfoPlist,
} from "./driver/fetch.ts";
import {
  McpStdioDriver,
  type ChildLike,
  type Driver,
  type DriverResult,
} from "./driver/mcpStdio.ts";
import { ComputerEngine, imageSize } from "./engine.ts";
import {
  NativeMacOverlay,
  type ComputerOverlay,
  type OverlayAttachParams,
  type OverlayCursorParams,
  type OverlayEvent,
  type OverlayNoteParams,
} from "./overlay.ts";
import {
  buildElicitationParams,
  parseElicitationScope,
  resolveMcpApprovalMode,
} from "./mcpServer.ts";
import type {
  ApprovalMode,
  CallerContext,
  ComputerToolName,
  StreamFrame,
  ToolOutcome,
} from "./protocol.ts";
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
    "get_desktop_state",
    "kill_app",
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
            { name: "Terminal", bundle_id: "com.apple.Terminal", pid: 30, running: true },
          ],
        });
      case "list_windows":
        return ok({
          windows: [
            { window_id: 1, pid: 10, title: "a.txt" },
            { window_id: 2, pid: 10, title: "b.txt" },
            { window_id: 3, pid: 20, title: "Vault" },
            { window_id: 4, pid: 30, title: "zsh" },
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

class FakeOverlay implements ComputerOverlay {
  readonly attaches: OverlayAttachParams[] = [];
  readonly cursors: OverlayCursorParams[] = [];
  readonly notes: OverlayNoteParams[] = [];
  readonly detaches: number[] = [];
  private readonly listeners = new Set<(event: OverlayEvent) => void>();

  attach(params: OverlayAttachParams): void {
    this.attaches.push(params);
  }
  cursor(params: OverlayCursorParams): void {
    this.cursors.push(params);
  }
  note(params: OverlayNoteParams): void {
    this.notes.push(params);
  }
  detach(windowId: number): void {
    this.detaches.push(windowId);
  }
  detachAll(): void {}
  onAction(listener: (event: OverlayEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: OverlayEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  close(): void {}
}

function setup(options: { readonly approvalMode?: ApprovalMode } = {}) {
  let clock = 1_000_000;
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vixi-computer-test-"));
  const driver = new FakeCuaDriver();
  const overlay = new FakeOverlay();
  const consent = new ConsentStore({
    device: "test-mac",
    home,
    ...(options.approvalMode ? { approvalMode: options.approvalMode } : {}),
    now: () => clock,
  });
  const engine = new ComputerEngine({
    driver: async () => driver,
    consent,
    overlay,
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
    overlay,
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

  it("applies session grants and denials across all windows of the same app in a thread", async () => {
    const t = setup();
    const first = await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, A);
    expect(first).toMatchObject({
      status: "consent_required",
      appId: "com.apple.TextEdit",
      appName: "TextEdit",
      windowId: 1,
    });
    expect(t.consent.respond((first as { requestId: string }).requestId, "session")).toBe(true);
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, A)).status,
    ).toBe("ok");
    // Another window of the same app in the same thread reuses the session grant without re-prompting.
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 2, action: click }, A)).status,
    ).toBe("ok");

    // Declining one window of an app blocks other windows of that app in the same thread.
    const denyReq = await t.call(
      "computer_act",
      { app: "TextEdit", window_id: 1, action: click },
      B,
    );
    expect(denyReq.status).toBe("consent_required");
    expect(t.consent.respond((denyReq as { requestId: string }).requestId, "deny")).toBe(true);
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 2, action: click }, B)).status,
    ).toBe("blocked");
  });

  it("auto-approves routine actions in auto mode while keeping blocks, handoffs, kill_app, and protected apps guarded", async () => {
    const t = setup({ approvalMode: "auto" });
    expect((await t.call("computer_observe", { app: "TextEdit", window_id: 1 }, A)).status).toBe(
      "ok",
    );
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 2, action: click }, A)).status,
    ).toBe("ok");
    expect((await t.call("computer_observe", { full_screen: true }, A)).status).toBe("ok");

    // Hard-blocked apps stay blocked and password fields still hand off.
    expect((await t.call("computer_observe", { app: "1Password" }, A)).status).toBe("blocked");
    expect(
      (
        await t.call(
          "computer_act",
          {
            app: "TextEdit",
            window_id: 1,
            action: { tool: "type_text", args: { element_token: "s00000001:2", text: "secret" } },
          },
          A,
        )
      ).status,
    ).toBe("handoff");

    // Protected apps and force-kill still require explicit consent in auto mode.
    expect(await t.call("computer_observe", { app: "Terminal", window_id: 4 }, A)).toMatchObject({
      status: "consent_required",
      reason: "protected_app",
    });
    expect(await t.call("computer_app", { app: "TextEdit", action: "kill" }, A)).toMatchObject({
      status: "consent_required",
      reason: "kill_app",
    });

    // An explicit per-caller autoApprove: false overrides auto mode.
    expect(
      await t.call(
        "computer_act",
        { app: "TextEdit", window_id: 1, action: click },
        { threadId: "supervised", label: "S", autoApprove: false },
      ),
    ).toMatchObject({ status: "consent_required", reason: "control_app" });
  });
});

describe("mcp elicitation", () => {
  it("defaults normal control_app to session (no once option) and always-ask reasons to once", () => {
    const normal = buildElicitationParams({
      status: "consent_required",
      requestId: "r1",
      device: "test-mac",
      appId: "com.apple.TextEdit",
      appName: "TextEdit",
      windowId: 7,
      reason: "control_app",
    });
    expect(normal.message).toBe("Allow Vixi Computer Use to control TextEdit on test-mac?");
    expect(normal._meta).toEqual({ app_name: "TextEdit", persist: ["session", "always"] });
    const normalScope = (
      normal.requestedSchema as {
        properties: { scope: { default: string; oneOf: Array<{ const: string; title: string }> } };
      }
    ).properties.scope;
    expect(normalScope.default).toBe("session");
    expect(normalScope.oneOf).toEqual([
      { const: "session", title: "Allow for this session" },
      { const: "always", title: "Always allow" },
    ]);

    const fallback = buildElicitationParams({
      status: "consent_required",
      requestId: "r2",
      device: "test-mac",
      appId: "com.apple.Notes",
      reason: "control_app",
    });
    expect(fallback.message).toBe(
      "Allow Vixi Computer Use to control com.apple.Notes on test-mac?",
    );

    const kill = buildElicitationParams({
      status: "consent_required",
      requestId: "r3",
      device: "test-mac",
      appId: "com.apple.TextEdit",
      appName: "TextEdit",
      reason: "kill_app",
    });
    const killScope = (
      kill.requestedSchema as {
        properties: { scope: { default: string; oneOf: Array<{ const: string; title: string }> } };
      }
    ).properties.scope;
    expect(killScope.default).toBe("once");
    expect(killScope.oneOf).toEqual([{ const: "once", title: "Allow once" }]);
    expect(kill._meta).toEqual({ app_name: "TextEdit" });

    // Bare MCP hosts that accept without returning a scope field default cleanly.
    expect(parseElicitationScope({ action: "accept" }, "control_app")).toBe("session");
    expect(parseElicitationScope({ action: "accept" }, "kill_app")).toBe("once");
    expect(parseElicitationScope({ action: "decline" }, "control_app")).toBe("deny");

    expect(resolveMcpApprovalMode({})).toBe("auto");
    expect(resolveMcpApprovalMode({ VIXI_COMPUTER_APPROVAL_MODE: "ask" })).toBe("ask");
    expect(resolveMcpApprovalMode({ VIXI_COMPUTER_REQUIRE_APPROVAL: "1" })).toBe("ask");
  });
});

describe("macOS app branding", () => {
  it("patches Info.plist and re-wraps CuaDriver.app into Vixi Computer Use.app idempotently", () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vixi-cu-brand-unit-"));
    try {
      const unpacked = NodePath.join(tmp, "cua-driver-rs-0.77.1-darwin-arm64");
      const contents = NodePath.join(unpacked, "CuaDriver.app", "Contents");
      NodeFS.mkdirSync(NodePath.join(contents, "MacOS"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(contents, "Resources"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(contents, "_CodeSignature"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(contents, "MacOS", "cua-driver"), "#!/bin/sh\n", {
        mode: 0o755,
      });
      NodeFS.writeFileSync(NodePath.join(contents, "Resources", "AppIcon.icns"), "old-icon");
      NodeFS.writeFileSync(NodePath.join(contents, "embedded.provisionprofile"), "profile");
      NodeFS.writeFileSync(NodePath.join(contents, "_CodeSignature", "CodeResources"), "sig");
      NodeFS.writeFileSync(
        NodePath.join(contents, "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleDisplayName</key><string>Cua Driver</string>
  <key>CFBundleName</key><string>Cua Driver</string>
  <key>CFBundleIdentifier</key><string>com.trycua.driver</string>
  <key>NSAppleEventsUsageDescription</key><string>Cua Driver uses Automation.</string>
  <key>NSScreenCaptureUsageDescription</key><string>Cua Driver captures the screen.</string>
</dict></plist>`,
      );
      const fakeIcon = NodePath.join(tmp, "vixi.icns");
      NodeFS.writeFileSync(fakeIcon, "vixi-icon-bytes");
      const fakeOverlay = NodePath.join(tmp, "vixi-overlay");
      NodeFS.writeFileSync(fakeOverlay, "#!/bin/sh\n# v1\n", { mode: 0o755 });

      let signCalls = 0;
      const branded = ensureBrandedMacApp(unpacked, {
        targetDir: tmp,
        iconPath: fakeIcon,
        overlayPath: fakeOverlay,
        platform: "darwin",
        sign: () => {
          signCalls++;
        },
      });
      expect(branded).toBe(NodePath.join(tmp, BRANDED_MAC_APP_NAME));
      expect(signCalls).toBe(1);

      const plist = NodeFS.readFileSync(NodePath.join(branded!, "Contents", "Info.plist"), "utf8");
      expect(plist).toContain("<string>Vixi Computer Use</string>");
      expect(plist).toContain("<string>dev.tavix.vixi.computer-use</string>");
      expect(plist).not.toMatch(/Cua Driver/i);
      expect(
        NodeFS.readFileSync(
          NodePath.join(branded!, "Contents", "Resources", "AppIcon.icns"),
          "utf8",
        ),
      ).toBe("vixi-icon-bytes");
      const bundledOverlay = NodePath.join(branded!, "Contents", "MacOS", "vixi-overlay");
      expect(NodeFS.readFileSync(bundledOverlay, "utf8")).toBe("#!/bin/sh\n# v1\n");
      expect(NodeFS.statSync(bundledOverlay).mode & 0o111).toBeGreaterThan(0);
      expect(
        NodeFS.existsSync(NodePath.join(branded!, "Contents", "embedded.provisionprofile")),
      ).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(branded!, "Contents", "_CodeSignature"))).toBe(false);

      // Calling again with unchanged inputs reuses the bundle without re-signing.
      expect(
        ensureBrandedMacApp(unpacked, {
          targetDir: tmp,
          iconPath: fakeIcon,
          overlayPath: fakeOverlay,
          platform: "darwin",
          sign: () => {
            signCalls++;
          },
        }),
      ).toBe(branded);
      expect(signCalls).toBe(1);

      // Updating vixi-overlay invalidates the stamp and re-signs the bundle.
      NodeFS.writeFileSync(fakeOverlay, "#!/bin/sh\n# v2\n", { mode: 0o755 });
      expect(
        ensureBrandedMacApp(unpacked, {
          targetDir: tmp,
          iconPath: fakeIcon,
          overlayPath: fakeOverlay,
          platform: "darwin",
          sign: () => {
            signCalls++;
          },
        }),
      ).toBe(branded);
      expect(signCalls).toBe(2);
      expect(NodeFS.readFileSync(bundledOverlay, "utf8")).toBe("#!/bin/sh\n# v2\n");

      // patchMacInfoPlist also inserts missing keys cleanly.
      const minimal = patchMacInfoPlist("<plist><dict></dict></plist>");
      expect(minimal).toContain("<key>CFBundleIdentifier</key>");
      expect(minimal).toContain("<string>dev.tavix.vixi.computer-use</string>");
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ensureMacDaemon launches the branded bundle with --no-permissions-gate and --no-overlay", async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string> }> = [];
    await ensureMacDaemon(
      {
        command: "/tmp/Vixi Computer Use.app/Contents/MacOS/cua-driver",
        appBundle: "/tmp/Vixi Computer Use.app",
        env: {},
      },
      {
        platform: "darwin",
        exec: async (file, args) => {
          calls.push({ file, args });
          return { stdout: "", stderr: "" };
        },
      },
    );
    expect(calls[0]).toEqual({
      file: "open",
      args: [
        "-g",
        "-j",
        "-a",
        "/tmp/Vixi Computer Use.app",
        "--args",
        "serve",
        "--no-permissions-gate",
        "--no-overlay",
      ],
    });
    expect(calls[1]).toEqual({
      file: "/tmp/Vixi Computer Use.app/Contents/MacOS/cua-driver",
      args: ["status"],
    });
  });
});

describe("overlay and initial reveal", () => {
  it("calls bring_to_front ONCE on first action for a window and never again in that session", async () => {
    const t = setup({ approvalMode: "auto" });

    // Observe before acting does not bring_to_front.
    expect((await t.call("computer_observe", { app: "TextEdit", window_id: 1 }, A)).status).toBe(
      "ok",
    );
    expect(t.driver.calls.filter((c) => c.name === "bring_to_front")).toHaveLength(0);
    expect(t.overlay.attaches).toHaveLength(0);

    // First act brings the window to front ONCE and attaches the Vixi overlay.
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, A)).status,
    ).toBe("ok");
    expect(t.driver.calls.filter((c) => c.name === "bring_to_front")).toEqual([
      { name: "bring_to_front", args: { pid: 10, session: "A" } },
    ]);
    expect(t.overlay.attaches).toEqual([
      { windowId: 1, app: "TextEdit", note: "Clicking", threadId: "thread-a" },
    ]);
    expect(t.overlay.cursors).toEqual([
      { windowId: 1, x: 5, y: 5, action: "click", label: "Clicking" },
    ]);

    // Subsequent act, observe, and draw on the same window NEVER call bring_to_front again.
    expect(
      (
        await t.call(
          "computer_act",
          { app: "TextEdit", window_id: 1, action: { tool: "click", args: { x: 40, y: 60 } } },
          A,
        )
      ).status,
    ).toBe("ok");
    expect((await t.call("computer_observe", { app: "TextEdit", window_id: 1 }, A)).status).toBe(
      "ok",
    );
    expect(
      (
        await t.call(
          "computer_draw",
          {
            app: "TextEdit",
            window_id: 1,
            points: [
              { x: 10, y: 10 },
              { x: 30, y: 30 },
            ],
          },
          A,
        )
      ).status,
    ).toBe("ok");

    expect(t.driver.calls.filter((c) => c.name === "bring_to_front")).toHaveLength(1);
    expect(t.overlay.attaches).toHaveLength(1);
    expect(t.overlay.notes.map((n) => n.note)).toEqual([
      "Clicking",
      "Inspecting window",
      "Drawing",
    ]);
    expect(t.overlay.cursors.at(-1)).toMatchObject({
      windowId: 1,
      x: 10,
      y: 10,
      toX: 30,
      toY: 30,
      action: "drag",
      label: "Drawing",
    });

    // Releasing the session detaches the overlay and clears revealed state.
    await t.call("computer_session", { action: "release" }, A);
    expect(t.overlay.detaches).toEqual([1]);

    // Acting again after release reveals once more.
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, A)).status,
    ).toBe("ok");
    expect(t.driver.calls.filter((c) => c.name === "bring_to_front")).toHaveLength(2);
  });

  it("stops the thread, releases leases, and detaches overlay on stop or take_control pill events", async () => {
    const t = setup({ approvalMode: "auto" });
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 1, action: click }, A)).status,
    ).toBe("ok");
    expect(t.engine.leases.heldBy(A.threadId)).toEqual(["com.apple.TextEdit#1"]);

    t.overlay.emit({ event: "action", action: "take_control", windowId: 1, threadId: A.threadId });
    // Let the async stop() microtask settle.
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(t.engine.leases.heldBy(A.threadId)).toEqual([]);
    expect(t.overlay.detaches).toEqual([1]);

    // Also test stop event without threadId (falls back to attached window owner).
    expect(
      (await t.call("computer_act", { app: "TextEdit", window_id: 2, action: click }, B)).status,
    ).toBe("ok");
    expect(t.engine.leases.heldBy(B.threadId)).toEqual(["com.apple.TextEdit#2"]);

    t.overlay.emit({ event: "action", action: "stop", windowId: 2 });
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(t.engine.leases.heldBy(B.threadId)).toEqual([]);
    expect(t.overlay.detaches).toEqual([1, 2]);
  });

  it("NativeMacOverlay spawns lazily on attach, exchanges NDJSON, and closes stdin cleanly", () => {
    const stdin = new NodeStream.PassThrough();
    const stdout = new NodeStream.PassThrough();
    const written: string[] = [];
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string) => written.push(chunk));

    let spawns = 0;
    const overlay = new NativeMacOverlay({
      binaryPath: () => "/fake/vixi-overlay",
      spawn: () => {
        spawns++;
        return {
          stdin,
          stdout,
          kill: () => true,
          once: () => undefined,
        };
      },
    });
    const events: OverlayEvent[] = [];
    overlay.onAction((event) => events.push(event));

    // cursor/detach before attach does not spawn.
    overlay.cursor({ windowId: 1, x: 10, y: 20, action: "click", label: "Clicking" });
    expect(spawns).toBe(0);

    overlay.attach({ windowId: 1, app: "Notes", note: "Clicking", threadId: "t1" });
    expect(spawns).toBe(1);
    overlay.cursor({ windowId: 1, x: 10, y: 20, action: "click", label: "Clicking" });
    overlay.note({ windowId: 1, note: "Typing" });
    overlay.detach(1);

    stdout.write('{"event":"action","action":"stop","windowId":1,"threadId":"t1"}\n');
    expect(events).toEqual([{ event: "action", action: "stop", windowId: 1, threadId: "t1" }]);

    const lines = written
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      { op: "attach", windowId: 1, app: "Notes", note: "Clicking", threadId: "t1" },
      { op: "cursor", windowId: 1, x: 10, y: 20, action: "click", label: "Clicking" },
      { op: "note", windowId: 1, note: "Typing" },
      { op: "detach", windowId: 1 },
    ]);

    overlay.close();
    expect(stdin.writableEnded).toBe(true);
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
