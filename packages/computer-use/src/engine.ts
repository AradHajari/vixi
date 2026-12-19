// The 8 computer_* tools on top of cua-driver, leases, policy and consent.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import {
  drawStroke,
  isBackgroundUnavailable,
  resample,
  sampleBezier,
  type Point,
} from "./canvas.ts";
import { ConsentStore, healthFromDriver, setupActions, setupOutcome } from "./consent.ts";
import { isDriverToolAllowed } from "./driver/allowlist.ts";
import { DriverTransportError, type Driver, type DriverResult } from "./driver/mcpStdio.ts";
import {
  ForegroundGate,
  LeaseTable,
  UserActiveError,
  leaseKey,
  type ForegroundHooks,
} from "./leases.ts";
import {
  ObservationLog,
  elementRow,
  isBlockedApp,
  isProtectedApp,
  secureRows,
  wrapScreenText,
} from "./policy.ts";
import { noopOverlay, type ComputerOverlay } from "./overlay.ts";
import type {
  CallerContext,
  ComputerApp,
  ComputerToolName,
  HealthReport,
  StreamFrame,
  ToolOutcome,
} from "./protocol.ts";
import { StreamHub, frameHash, type CapturedFrame } from "./stream.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const MAX_STEPS = 25;
const STEP_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "set_value",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "move_cursor",
]);
const TYPING_TOOLS = new Set(["type_text", "set_value"]);
const HEALTH_OK_TTL_MS = 60_000;
// Step args that could redirect a run_steps item to another app/window or bypass the foreground gate.
const STRIPPED_STEP_ARGS = new Set([
  "app",
  "window",
  "pid",
  "window_id",
  "target",
  "scope",
  "delivery_mode",
  "session",
  "foreground_fallback",
]);

function sanitizeStepArgs(raw: Args | undefined): Args {
  if (!raw) return {};
  const out: Args = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!STRIPPED_STEP_ARGS.has(key)) out[key] = value;
  }
  return out;
}

interface Target {
  readonly appId: string;
  readonly name: string;
  readonly pid?: number;
  readonly windowId?: number;
}

type Args = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);
const int = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined;
const err = (
  code: Extract<ToolOutcome, { status: "error" }>["code"],
  message: string,
): ToolOutcome => ({
  status: "error",
  code,
  message,
});

export function cursorLabel(caller: CallerContext): string {
  return caller.label ?? `agent-${caller.threadId.slice(0, 6)}`;
}

function formatStepNote(step: { tool?: string; args?: Args } | undefined): string {
  switch (step?.tool) {
    case "click":
      return "Clicking";
    case "double_click":
      return "Double-clicking";
    case "right_click":
      return "Right-clicking";
    case "type_text":
    case "set_value":
      return "Typing";
    case "press_key":
    case "hotkey":
      return "Pressing key";
    case "scroll":
      return "Scrolling";
    case "drag":
      return "Dragging";
    case "move_cursor":
      return "Moving cursor";
    case "draw":
      return "Drawing";
    default:
      return "Working";
  }
}

export function imageSize(b64: string): { width: number; height: number } {
  const buf = Buffer.from(b64.slice(0, 8192), "base64");
  if (buf.length >= 24 && buf.toString("latin1", 1, 4) === "PNG") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1]!;
      offset += 2;
      if (
        marker === 0xd8 ||
        marker === 0xd9 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      )
        continue;
      const length = buf.readUInt16BE(offset);
      if (length < 2 || offset + length > buf.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return { height: buf.readUInt16BE(offset + 3), width: buf.readUInt16BE(offset + 5) };
      }
      offset += length;
    }
  }
  return { width: 0, height: 0 };
}

async function macIdleMs(): Promise<number> {
  if (process.platform !== "darwin") return Number.POSITIVE_INFINITY;
  try {
    const { stdout } = await execFile("ioreg", ["-c", "IOHIDSystem", "-d", "4"]);
    const match = /"HIDIdleTime" = (\d+)/.exec(stdout);
    return match ? Number(match[1]) / 1e6 : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

interface RawWindow {
  window_id?: number;
  id?: number;
  pid?: number;
  owner_pid?: number;
  title?: string;
  name?: string;
  app_name?: string;
  owner_name?: string;
  bundle_id?: string;
}
interface RawApp {
  name?: string;
  bundle_id?: string;
  pid?: number;
  running?: boolean;
  active?: boolean;
}

export interface EngineOptions {
  readonly driver: () => Promise<Driver>;
  readonly consent: ConsentStore;
  readonly overlay?: ComputerOverlay;
  readonly platform?: HealthReport["platform"];
  readonly now?: () => number;
  readonly foreground?: Partial<ForegroundHooks>;
  readonly streamScheduler?: ConstructorParameters<typeof StreamHub>[0]["scheduler"];
}

export class ComputerEngine {
  readonly stream: StreamHub;
  readonly leases: LeaseTable;
  readonly observations: ObservationLog;
  private readonly consent: ConsentStore;
  private readonly overlay: ComputerOverlay;
  private readonly getDriver: () => Promise<Driver>;
  private readonly platform: HealthReport["platform"];
  private readonly gate: ForegroundGate;
  private readonly controllers = new Map<string, Set<AbortController>>();
  private readonly penDown = new Map<string, Target>();
  private readonly cursors = new Map<number, NonNullable<StreamFrame["cursor"]>>();
  private readonly windows = new Map<number, Target>();
  private readonly revealedWindows = new Set<string>();
  private readonly attachedWindows = new Map<number, string>();
  private healthyUntil = 0;
  private readonly now: () => number;

  constructor(options: EngineOptions) {
    this.getDriver = options.driver;
    this.consent = options.consent;
    this.overlay = options.overlay ?? noopOverlay();
    this.platform = options.platform ?? (process.platform as HealthReport["platform"]);
    this.now = options.now ?? Date.now;
    this.leases = new LeaseTable({ now: this.now });
    this.observations = new ObservationLog({ now: this.now });
    this.overlay.onAction((event) => {
      if (event.event === "window_closed") {
        const owner = this.attachedWindows.get(event.windowId);
        this.attachedWindows.delete(event.windowId);
        if (owner) this.revealedWindows.delete(`${owner}:${event.windowId}`);
        return;
      }
      const targetThread = event.threadId ?? this.attachedWindows.get(event.windowId);
      void this.stop(targetThread);
    });
    const system: CallerContext = { threadId: "system", label: "vixi" };
    this.gate = new ForegroundGate({
      idleMs: options.foreground?.idleMs ?? macIdleMs,
      wait: options.foreground?.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      frontmost:
        options.foreground?.frontmost ??
        (async () => {
          const r = await this.drive(system, "list_apps", {});
          const apps = (r.data.apps ?? []) as RawApp[];
          const active = apps.find((a) => a.active && (a.pid ?? 0) > 0);
          return active?.pid !== undefined ? String(active.pid) : undefined;
        }),
      restore:
        options.foreground?.restore ??
        (async (appPid) => {
          const pid = Number(appPid);
          if (!Number.isInteger(pid) || pid <= 0) return;
          await this.drive(system, "bring_to_front", { pid });
        }),
    });
    this.stream = new StreamHub({
      capture: (windowId) => this.captureWindow(windowId),
      cursorFor: (windowId) => this.cursors.get(windowId),
      ...(options.streamScheduler ? { scheduler: options.streamScheduler } : {}),
      now: this.now,
    });
  }

  async health(): Promise<HealthReport> {
    let driver: Driver;
    try {
      driver = await this.getDriver();
    } catch {
      return withActions({ platform: this.platform, ok: false, missing: ["driver"] });
    }
    try {
      const r = await driver.call("health_report", {});
      const report = withActions(healthFromDriver(r.data, this.platform));
      this.healthyUntil = report.ok ? this.now() + HEALTH_OK_TTL_MS : 0;
      return report;
    } catch {
      return withActions({ platform: this.platform, ok: false, missing: ["driver"] });
    }
  }

  private async setupGate(): Promise<ToolOutcome | undefined> {
    if (this.now() < this.healthyUntil) return undefined;
    return setupOutcome(this.consent.device, await this.health());
  }

  async call(name: ComputerToolName, args: Args, caller: CallerContext): Promise<ToolOutcome> {
    try {
      if (name === "computer_session") return await this.session(args, caller);
      if (name === "computer_handoff") return this.handoff(args, caller);
      const setup = await this.setupGate();
      if (setup) return setup;
      switch (name) {
        case "computer_list":
          return await this.list(args, caller);
        case "computer_observe":
          return await this.observe(args, caller);
        case "computer_act":
          return await this.act(args, caller);
        case "computer_draw":
          return await this.draw(args, caller);
        case "computer_app":
          return await this.app(args, caller);
        case "computer_clipboard":
          return await this.clipboard(args, caller);
      }
    } catch (error) {
      if (error instanceof UserActiveError) return err("user_active", error.message);
      if (error instanceof DriverTransportError && error.code === "aborted")
        return err("stopped", "stopped by the user");
      return err("driver_error", error instanceof Error ? error.message : String(error));
    }
    return err("driver_error", `unknown tool ${String(name)}`);
  }

  private async drive(
    caller: CallerContext,
    tool: string,
    args: Args,
    fullScreen = false,
  ): Promise<DriverResult> {
    if (!isDriverToolAllowed(tool, { fullScreenConsented: fullScreen })) {
      throw new Error(`${tool} is not available to agents`);
    }
    const driver = await this.getDriver();
    const controller = new AbortController();
    let set = this.controllers.get(caller.threadId);
    if (!set) this.controllers.set(caller.threadId, (set = new Set()));
    set.add(controller);
    try {
      const withSession =
        tool === "health_report" ? args : { ...args, session: cursorLabel(caller) };
      return await driver.call(tool, withSession, { signal: controller.signal });
    } finally {
      set.delete(controller);
    }
  }

  private async listing(caller: CallerContext): Promise<ComputerApp[]> {
    const [appsResult, windowsResult] = await Promise.all([
      this.drive(caller, "list_apps", {}),
      this.drive(caller, "list_windows", {}),
    ]);
    const rawApps = ((appsResult.data.apps ?? []) as RawApp[]).filter(
      (a) => a.running !== false && (a.pid ?? 0) > 0,
    );
    const rawWindows = (windowsResult.data.windows ?? []) as RawWindow[];
    const apps = new Map<
      number,
      {
        appId: string;
        name: string;
        pid: number;
        windows: Array<{ windowId: number; title: string }>;
      }
    >();
    for (const a of rawApps) {
      const name = a.name ?? a.bundle_id ?? `pid ${a.pid}`;
      apps.set(a.pid!, { appId: a.bundle_id ?? name, name, pid: a.pid!, windows: [] });
    }
    for (const w of rawWindows) {
      const windowId = w.window_id ?? w.id;
      const pid = w.pid ?? w.owner_pid;
      if (windowId === undefined || pid === undefined) continue;
      let app = apps.get(pid);
      if (!app) {
        const name = w.app_name ?? w.owner_name ?? `pid ${pid}`;
        app = { appId: w.bundle_id ?? name, name, pid, windows: [] };
        apps.set(pid, app);
      }
      app.windows.push({ windowId, title: w.title ?? w.name ?? "" });
      this.windows.set(windowId, { appId: app.appId, name: app.name, pid, windowId });
    }
    return [...apps.values()].filter((a) => !isBlockedApp(a));
  }

  private async resolve(args: Args, caller: CallerContext): Promise<Target | ToolOutcome> {
    const windowId = int(args.window_id ?? args.windowId);
    const rawApp = str(args.app ?? args.appId);
    const app = rawApp?.toLowerCase();
    const cached = windowId !== undefined ? this.windows.get(windowId) : undefined;
    if (cached && (!app || cached.appId.toLowerCase() === app || cached.name.toLowerCase() === app))
      return cached;
    const apps = await this.listing(caller);
    const match = apps.find(
      (a) =>
        (app && (a.appId.toLowerCase() === app || a.name.toLowerCase() === app)) ||
        (windowId !== undefined && a.windows.some((w) => w.windowId === windowId)),
    );
    if (!match) {
      if (app && isBlockedApp({ appId: app }))
        return { status: "blocked", message: `${rawApp} can never be operated by an agent` };
      return {
        status: "not_found",
        message: `no running app or window matches ${String(rawApp ?? windowId)}: call computer_list`,
      };
    }
    const win =
      windowId !== undefined
        ? match.windows.find((w) => w.windowId === windowId)
        : match.windows[0];
    return {
      appId: match.appId,
      name: match.name,
      ...(match.pid !== undefined ? { pid: match.pid } : {}),
      ...(win ? { windowId: win.windowId } : {}),
    };
  }

  /** blocked → consent → (writes) lease. undefined when the call may go ahead. */
  private gateTarget(
    target: Target,
    caller: CallerContext,
    write: boolean,
  ): ToolOutcome | undefined {
    if (isBlockedApp(target))
      return { status: "blocked", message: `${target.name} can never be operated by an agent` };
    const consent = this.consent.check({
      threadId: caller.threadId,
      appId: target.appId,
      appName: target.name,
      ...(target.windowId !== undefined ? { windowId: target.windowId } : {}),
      reason: isProtectedApp(target) ? "protected_app" : "control_app",
      ...(caller.autoApprove !== undefined ? { autoApprove: caller.autoApprove } : {}),
    });
    if (consent) return consent;
    if (!write) return undefined;
    const lease = this.leases.acquire(leaseKey(target.appId, target.windowId), caller.threadId);
    if (!lease.ok) {
      return err(
        "lease_busy",
        `another agent (${lease.holder}) is using this window; pick another window or try later`,
      );
    }
    return undefined;
  }

  private windowArgs(target: Target): Args {
    return {
      ...(target.pid !== undefined ? { pid: target.pid } : {}),
      ...(target.windowId !== undefined ? { window_id: target.windowId } : {}),
    };
  }

  /**
   * Show the target window ONCE on its first write action for a thread so macOS reveals its Space
   * and the Space-bound overlay attaches there. Subsequent actions run silently in the background.
   */
  private async revealWindowOnce(
    caller: CallerContext,
    target: Target,
    note?: string,
  ): Promise<void> {
    if (target.windowId === undefined) return;
    const key = `${caller.threadId}:${target.windowId}`;
    if (!this.revealedWindows.has(key)) {
      this.revealedWindows.add(key);
      this.attachedWindows.set(target.windowId, caller.threadId);
      if (target.pid !== undefined) {
        await this.drive(caller, "bring_to_front", { pid: target.pid }).catch(() => undefined);
      }
      this.overlay.attach({
        windowId: target.windowId,
        app: target.name,
        ...(note ? { note } : {}),
        threadId: caller.threadId,
      });
    } else if (note) {
      this.overlay.note({ windowId: target.windowId, note });
    }
  }

  private emitOverlayCursor(
    target: Target,
    step: { tool?: string; args?: Args } | undefined,
    label: string,
  ): void {
    if (target.windowId === undefined) return;
    const x = int(step?.args?.x) ?? int(step?.args?.from_x);
    const y = int(step?.args?.y) ?? int(step?.args?.from_y);
    const toX = int(step?.args?.to_x);
    const toY = int(step?.args?.to_y);
    this.overlay.cursor({
      windowId: target.windowId,
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      ...(toX !== undefined ? { toX } : {}),
      ...(toY !== undefined ? { toY } : {}),
      ...(step?.tool ? { action: step.tool } : {}),
      label,
    });
  }

  private detachThreadOverlays(threadId?: string): void {
    for (const key of this.revealedWindows) {
      if (threadId === undefined || key.startsWith(`${threadId}:`)) {
        this.revealedWindows.delete(key);
      }
    }
    for (const [windowId, ownerThread] of this.attachedWindows) {
      if (threadId === undefined || ownerThread === threadId) {
        this.attachedWindows.delete(windowId);
        this.overlay.detach(windowId);
      }
    }
  }

  private async list(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    const filter = str(args.app ?? args.appId)?.toLowerCase();
    const apps = (await this.listing(caller)).filter(
      (a) => !filter || a.appId.toLowerCase() === filter || a.name.toLowerCase().includes(filter),
    );
    return { status: "ok", result: { computer: this.consent.device, apps } };
  }

  private screenshotArgs(args: Args): Args {
    if (args.screenshot === false) return {};
    const maxDim = int(args.max_dimension);
    if (args.high_res === true) {
      return {
        screenshot_format: "png",
        ...(maxDim !== undefined && maxDim > 0 ? { max_dimension: maxDim } : {}),
      };
    }
    return {
      screenshot_format: "jpeg",
      screenshot_quality: 75,
      max_dimension: maxDim !== undefined && maxDim > 0 ? maxDim : 1280,
    };
  }

  private async observe(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    if (args.full_screen === true) {
      const consent = this.consent.check({
        threadId: caller.threadId,
        appId: "desktop",
        reason: "full_screen",
        ...(caller.autoApprove !== undefined ? { autoApprove: caller.autoApprove } : {}),
      });
      if (consent) return consent;
      const r = await this.drive(caller, "get_desktop_state", this.screenshotArgs(args), true);
      if (r.isError) return err("driver_error", r.text);
      this.consent.audit({ type: "observe", threadId: caller.threadId, appId: "desktop" });
      return {
        status: "ok",
        result: {
          screen_text: wrapScreenText(r.text),
          ...(r.image ? { screenshot: r.image } : {}),
        },
      };
    }
    const target = await this.resolve(args, caller);
    if ("status" in target) return target;
    const blocked = this.gateTarget(target, caller, false);
    if (blocked) return blocked;
    if (
      target.windowId !== undefined &&
      this.revealedWindows.has(`${caller.threadId}:${target.windowId}`)
    ) {
      this.overlay.note({ windowId: target.windowId, note: "Inspecting window" });
      this.overlay.cursor({
        windowId: target.windowId,
        action: "move",
        label: "Inspecting window",
      });
    }
    const r = await this.drive(caller, "get_window_state", {
      ...this.windowArgs(target),
      ...(str(args.query) ? { query: args.query } : {}),
      include_screenshot: args.screenshot !== false,
      ...this.screenshotArgs(args),
    });
    if (r.isError) return err("driver_error", r.text);
    this.observations.record(caller.threadId, target.appId, target.windowId, r.text);
    this.consent.audit({
      type: "observe",
      threadId: caller.threadId,
      appId: target.appId,
      windowId: target.windowId,
    });
    return {
      status: "ok",
      result: {
        app: target.appId,
        window_id: target.windowId,
        snapshot_id: r.data.snapshot_id,
        screen_text: wrapScreenText(r.text),
        ...(r.image ? { screenshot: r.image } : {}),
      },
    };
  }

  private async act(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    const steps = (
      Array.isArray(args.steps) ? args.steps : args.action ? [args.action] : []
    ) as Array<{ tool?: string; args?: Args }>;
    if (steps.length === 0) return err("driver_error", "give an action or steps");
    if (steps.length > MAX_STEPS) return err("driver_error", `at most ${MAX_STEPS} steps per call`);
    const bad = steps.find((s) => !s.tool || !STEP_TOOLS.has(s.tool));
    if (bad) return err("driver_error", `unknown action ${String(bad.tool)}`);
    const target = await this.resolve(args, caller);
    if ("status" in target) return target;
    const gated = this.gateTarget(target, caller, true);
    if (gated) return gated;

    const typing = steps.filter((s) => TYPING_TOOLS.has(s.tool!));
    if (typing.length > 0) {
      const tree = this.observations.fresh(caller.threadId, target.appId, target.windowId);
      if (tree === undefined) {
        return err(
          "stale_observation",
          "observe this window (computer_observe) right before typing into it",
        );
      }
      const secure = secureRows(tree);
      const focusedSecure = tree
        .split("\n")
        .some((l) => /focus/i.test(l) && /secure|password/i.test(l));
      if (
        typing.some((s) => {
          const row = elementRow(s.args?.element_token);
          return row !== undefined ? secure.has(row) : focusedSecure;
        })
      ) {
        return {
          status: "handoff",
          message:
            "This is a password or secure field. Ask the user to type it themselves (computer_handoff).",
        };
      }
    }

    const lastStep = steps[steps.length - 1];
    const stepNote = formatStepNote(lastStep);
    await this.revealWindowOnce(caller, target, stepNote);
    this.emitOverlayCursor(target, lastStep, stepNote);

    const batch: Args = {
      ...this.windowArgs(target),
      steps: steps.map((s) => ({ tool: s.tool, args: sanitizeStepArgs(s.args) })),
      ...(args.look_after === true
        ? {
            observe: {
              include_screenshot: args.screenshot !== false,
              ...(str(args.query) ? { query: args.query } : {}),
              ...this.screenshotArgs(args),
            },
          }
        : {}),
    };
    let r = await this.drive(caller, "run_steps", batch);
    let foreground = false;
    if (isBackgroundUnavailable(r)) {
      foreground = true;
      r = await this.gate.run(async (check) => {
        await check();
        return this.drive(caller, "run_steps", { ...batch, foreground_fallback: true });
      });
    }
    this.afterAction(caller, target, steps[steps.length - 1]);
    this.consent.audit({
      type: "act",
      threadId: caller.threadId,
      appId: target.appId,
      windowId: target.windowId,
      tools: steps.map((s) => s.tool),
      foreground,
      ok: !r.isError,
    });
    if (r.isError) return err("driver_error", r.text || "the action failed");
    if (args.look_after === true)
      this.observations.record(caller.threadId, target.appId, target.windowId, r.text);
    return {
      status: "ok",
      result: {
        steps: r.data.steps ?? r.data,
        foreground,
        ...(args.look_after === true ? { screen_text: wrapScreenText(r.text) } : {}),
        ...(r.image ? { screenshot: r.image } : {}),
      },
    };
  }

  private afterAction(
    caller: CallerContext,
    target: Target,
    step: { tool?: string; args?: Args } | undefined,
  ): void {
    if (target.windowId === undefined) return;
    const x = int(step?.args?.x) ?? int(step?.args?.to_x);
    const y = int(step?.args?.y) ?? int(step?.args?.to_y);
    if (x !== undefined && y !== undefined) {
      this.cursors.set(target.windowId, {
        x,
        y,
        label: cursorLabel(caller),
        ...(step?.tool ? { action: step.tool } : {}),
      });
    }
    this.stream.bump(target.windowId);
  }

  private async fingerprint(caller: CallerContext, target: Target): Promise<string | undefined> {
    const r = await this.drive(caller, "get_window_state", {
      ...this.windowArgs(target),
      include_accessibility_tree: false,
    });
    return r.image ? frameHash(r.image.data) : undefined;
  }

  private async draw(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    const toPoints = (v: unknown) =>
      Array.isArray(v)
        ? (v as Point[]).filter((p) => typeof p?.x === "number" && typeof p?.y === "number")
        : [];
    const control = toPoints(args.control_points);
    const path = control.length >= 2 ? sampleBezier(control) : resample(toPoints(args.points));
    if (path.length < 2) return err("driver_error", "give at least two points or control_points");
    const target = await this.resolve(args, caller);
    if ("status" in target) return target;
    const gated = this.gateTarget(target, caller, true);
    if (gated) return gated;
    await this.revealWindowOnce(caller, target, "Drawing");
    if (target.windowId !== undefined) {
      const start = path[0]!;
      const end = path[path.length - 1]!;
      this.overlay.cursor({
        windowId: target.windowId,
        x: Math.round(start.x),
        y: Math.round(start.y),
        toX: Math.round(end.x),
        toY: Math.round(end.y),
        action: "drag",
        label: "Drawing",
      });
    }
    const driver = await this.getDriver();
    this.penDown.set(caller.threadId, target);
    try {
      const outcome = await drawStroke(
        {
          penTools: driver.tools.has("mouse_button_down"),
          runSteps: (batch) => this.drive(caller, "run_steps", batch),
          fingerprint: () => this.fingerprint(caller, target),
          foreground: (fn) =>
            this.gate.run(async (check) => {
              await check();
              return fn();
            }),
        },
        path,
        {
          ...(target.pid !== undefined ? { pid: target.pid } : {}),
          ...(target.windowId !== undefined ? { windowId: target.windowId } : {}),
        },
      );
      const last = path[path.length - 1]!;
      this.afterAction(caller, target, { tool: "draw", args: { x: last.x, y: last.y } });
      this.consent.audit({
        type: "draw",
        threadId: caller.threadId,
        appId: target.appId,
        windowId: target.windowId,
        points: path.length,
        status: outcome.status,
      });
      return outcome;
    } finally {
      this.penDown.delete(caller.threadId);
    }
  }

  private async app(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    const action = str(args.action);
    const appArg = str(args.app ?? args.appId);
    if (!appArg) return err("driver_error", "give app");
    if (action === "launch") {
      if (isBlockedApp({ appId: appArg }))
        return { status: "blocked", message: `${appArg} can never be operated by an agent` };
      const consent = this.consent.check({
        threadId: caller.threadId,
        appId: appArg,
        ...(!appArg.includes(".") ? { appName: appArg } : {}),
        reason: isProtectedApp({ appId: appArg }) ? "protected_app" : "control_app",
        ...(caller.autoApprove !== undefined ? { autoApprove: caller.autoApprove } : {}),
      });
      if (consent) return consent;
      const r = await this.drive(
        caller,
        "launch_app",
        appArg.includes(".") ? { bundle_id: appArg } : { name: appArg },
      );
      this.consent.audit({
        type: "app",
        action,
        threadId: caller.threadId,
        appId: appArg,
        ok: !r.isError,
      });
      return r.isError ? err("driver_error", r.text) : { status: "ok", result: r.data };
    }
    const target = await this.resolve(args, caller);
    if ("status" in target) return target;
    if (action === "kill") {
      if (isBlockedApp(target))
        return { status: "blocked", message: `${target.name} can never be operated by an agent` };
      const consent = this.consent.check({
        threadId: caller.threadId,
        appId: target.appId,
        appName: target.name,
        reason: "kill_app",
        ...(caller.autoApprove !== undefined ? { autoApprove: caller.autoApprove } : {}),
      });
      if (consent) return consent;
    } else {
      const gated = this.gateTarget(target, caller, true);
      if (gated) return gated;
    }
    const r =
      action === "kill"
        ? await this.drive(caller, "kill_app", { pid: target.pid })
        : action === "focus"
          ? await this.drive(caller, "bring_to_front", { pid: target.pid })
          : action === "quit"
            ? await this.drive(caller, "hotkey", {
                ...this.windowArgs(target),
                keys: this.platform === "darwin" ? ["cmd", "q"] : ["alt", "f4"],
              })
            : undefined;
    if (!r) return err("driver_error", "action is launch, focus, quit or kill");
    this.consent.audit({
      type: "app",
      action,
      threadId: caller.threadId,
      appId: target.appId,
      ok: !r.isError,
    });
    return r.isError ? err("driver_error", r.text) : { status: "ok", result: r.data };
  }

  private async clipboard(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    const consent = this.consent.check({
      threadId: caller.threadId,
      appId: "clipboard",
      reason: "clipboard",
      ...(caller.autoApprove !== undefined ? { autoApprove: caller.autoApprove } : {}),
    });
    if (consent) return consent;
    const write = args.action === "write";
    const r = write
      ? await this.drive(caller, "clipboard_write", { text: str(args.text) ?? "" })
      : await this.drive(caller, "clipboard_read", { include_text: true });
    this.consent.audit({
      type: "clipboard",
      action: write ? "write" : "read",
      threadId: caller.threadId,
      ok: !r.isError,
    });
    if (r.isError) return err("driver_error", r.text);
    return {
      status: "ok",
      result: write ? { written: true } : { screen_text: wrapScreenText(r.text) },
    };
  }

  private handoff(args: Args, caller: CallerContext): ToolOutcome {
    const message =
      str(args.message) ?? "Please take over on the computer, then tell the agent to continue.";
    this.consent.audit({
      type: "handoff",
      threadId: caller.threadId,
      appId: str(args.app),
      message,
    });
    return { status: "handoff", message };
  }

  private async session(args: Args, caller: CallerContext): Promise<ToolOutcome> {
    if (args.action === "release") {
      this.detachThreadOverlays(caller.threadId);
      return { status: "ok", result: { released: this.leases.release(caller.threadId) } };
    }
    if (args.action === "stop") return { status: "ok", result: await this.stop(caller.threadId) };
    if (args.action === "revoke" && Array.isArray(args.appIds)) {
      const appIds = args.appIds.filter((id): id is string => typeof id === "string");
      return { status: "ok", result: { revoked: this.consent.revoke(appIds) } };
    }
    return {
      status: "ok",
      result: {
        computer: this.consent.device,
        leases: this.leases.heldBy(caller.threadId),
        pending: this.consent.list().filter((p) => p.threadId === caller.threadId),
        cursor: cursorLabel(caller),
      },
    };
  }

  /** Cancel in-flight calls, lift any held pen, end foreground bursts, drop leases. No threadId: everyone. */
  async stop(threadId?: string): Promise<{ cancelled: number; released: number }> {
    let cancelled = 0;
    for (const [id, set] of this.controllers) {
      if (threadId !== undefined && id !== threadId) continue;
      for (const controller of set) {
        controller.abort();
        cancelled++;
      }
      set.clear();
    }
    if (threadId === undefined) this.gate.abortAll();
    const driver = await this.getDriver().catch(() => undefined);
    for (const [id, target] of this.penDown) {
      if (threadId !== undefined && id !== threadId) continue;
      this.penDown.delete(id);
      if (driver?.tools.has("mouse_button_up")) {
        await driver.call("mouse_button_up", this.windowArgs(target)).catch(() => undefined);
      }
    }
    const released = this.leases.release(threadId);
    this.detachThreadOverlays(threadId);
    if (threadId !== undefined) {
      this.observations.forget(threadId);
      this.consent.dropThread(threadId);
    }
    this.consent.audit({ type: "stop", threadId: threadId ?? "*", cancelled, released });
    return { cancelled, released };
  }

  private async captureWindow(windowId: number): Promise<CapturedFrame | undefined> {
    const streamCaller: CallerContext = { threadId: "stream", label: "vixi-stream" };
    let known = this.windows.get(windowId);
    if (!known || known.pid === undefined) {
      await this.listing(streamCaller).catch(() => undefined);
      known = this.windows.get(windowId);
    }
    if (!known || known.pid === undefined || isBlockedApp(known)) return undefined;
    const r = await this.drive(streamCaller, "get_window_state", {
      window_id: windowId,
      pid: known.pid,
      include_accessibility_tree: false,
      display_only: true,
      screenshot_format: "jpeg",
      screenshot_quality: 75,
      max_dimension: 1280,
    });
    if (r.isError || !r.image) return undefined;
    const size = imageSize(r.image.data);
    return {
      mime: r.image.mime.includes("jpeg") ? "image/jpeg" : "image/png",
      data: r.image.data,
      width: int(r.data.width) ?? int(r.data.screenshot_width) ?? size.width,
      height: int(r.data.height) ?? int(r.data.screenshot_height) ?? size.height,
    };
  }
}

function withActions(report: HealthReport): HealthReport {
  return { ...report, actions: setupActions(report.platform, report.missing) };
}
