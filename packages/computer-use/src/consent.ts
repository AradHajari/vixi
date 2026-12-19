// Tier 0: OS permissions (setup_required). Tier 1: per-app grants (consent_required), with an append-only audit log.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  ApprovalMode,
  ConsentReason,
  ConsentRequest,
  ConsentScope,
  HealthReport,
  PermissionName,
  SetupAction,
  ToolOutcome,
} from "./protocol.ts";

/** Reasons that never ride on a standing grant: each use asks again. */
export const ALWAYS_ASK_REASONS: ReadonlySet<ConsentReason> = new Set([
  "clipboard",
  "recording",
  "kill_app",
  "protected_app",
  "full_screen",
]);

/** Reasons that still require explicit approval even in auto mode. */
export const AUTO_ASK_REASONS: ReadonlySet<ConsentReason> = new Set(["kill_app", "protected_app"]);

export function isAlwaysAskReason(reason: ConsentReason): boolean {
  return ALWAYS_ASK_REASONS.has(reason);
}
const SESSION_IDLE_MS = 30 * 60_000;
const SESSION_MAX_MS = 8 * 60 * 60_000;

/** Map a cua-driver `health_report` (schema_version 1) to the permissions still missing. */
export function healthFromDriver(
  raw: Record<string, unknown> | undefined,
  platform: HealthReport["platform"],
): HealthReport {
  if (!raw) return { platform, ok: false, missing: ["driver"] };
  const refusal = raw.refusal as { readonly code?: string } | undefined;
  if (raw.status === "refused" && refusal?.code === "permissions_pending") {
    return {
      platform,
      ...(typeof raw.driver_version === "string" ? { driverVersion: raw.driver_version } : {}),
      ok: false,
      missing: platform === "darwin" ? ["accessibility", "screen_recording"] : ["accessibility"],
    };
  }
  const checks = (Array.isArray(raw.checks) ? raw.checks : []) as ReadonlyArray<{
    name?: string;
    status?: string;
  }>;
  const failed = new Set(checks.filter((c) => c.status === "fail").map((c) => c.name));
  const missing = new Set<PermissionName>();
  if (failed.has("tcc_accessibility") || failed.has("ax_capability")) missing.add("accessibility");
  if (failed.has("tcc_screen_recording") || failed.has("screen_capture_capability"))
    missing.add("screen_recording");
  if (failed.has("session_active") || failed.has("windowserver_connection")) missing.add("display");
  return {
    platform,
    ...(typeof raw.driver_version === "string" ? { driverVersion: raw.driver_version } : {}),
    ok: missing.size === 0,
    missing: [...missing],
  };
}

export function setupActions(
  platform: HealthReport["platform"],
  missing: ReadonlyArray<PermissionName>,
): SetupAction[] {
  return missing.map((permission): SetupAction => {
    if (permission === "driver") {
      return {
        permission,
        label: "Install Vixi Computer Use driver",
        url: "npx @vixi/computer-use fetch-driver",
      };
    }
    if (platform === "darwin") {
      if (permission === "accessibility") {
        return {
          permission,
          label: "Turn on Vixi Computer Use in Privacy & Security → Accessibility",
          url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        };
      }
      if (permission === "screen_recording") {
        return {
          permission,
          label:
            "Turn on Vixi Computer Use in Privacy & Security → Screen & System Audio Recording",
          url: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        };
      }
      return { permission, label: "Unlock the Mac and stay signed in to a desktop session" };
    }
    if (platform === "win32") {
      return permission === "display"
        ? {
            permission,
            label: "Sign in to an interactive desktop session (not a locked or service session)",
          }
        : {
            permission,
            label: "Run the driver as your signed-in user, not elevated or as a service",
            url: "ms-settings:privacy",
          };
    }
    if (permission === "accessibility") {
      return {
        permission,
        label: "Turn on desktop accessibility (AT-SPI)",
        url: "gsettings set org.gnome.desktop.interface toolkit-accessibility true",
      };
    }
    if (permission === "screen_recording") {
      return {
        permission,
        label: "Allow screen capture (accept the desktop portal prompt, or use an X11 session)",
      };
    }
    return {
      permission,
      label: "Run inside a graphical desktop session (DISPLAY or WAYLAND_DISPLAY set)",
    };
  });
}

export function setupOutcome(device: string, health: HealthReport): ToolOutcome | undefined {
  if (health.ok) return undefined;
  return {
    status: "setup_required",
    device,
    missing: health.missing,
    actions: setupActions(health.platform, health.missing),
  };
}

interface SessionGrant {
  readonly createdAt: number;
  lastUsed: number;
  readonly deny: boolean;
}

export interface ConsentCheck {
  readonly threadId: string;
  readonly appId: string;
  readonly appName?: string;
  readonly windowId?: number;
  readonly reason: ConsentReason;
  readonly autoApprove?: boolean;
}

export class ConsentStore {
  readonly device: string;
  readonly approvalMode: ApprovalMode;
  private readonly home: string;
  private readonly now: () => number;
  private readonly emit: (request: ConsentRequest) => void;
  private readonly pending = new Map<string, ConsentRequest>();
  private readonly once = new Set<string>();
  private readonly sessions = new Map<string, SessionGrant>();
  private always: Set<string>;

  constructor(options: {
    readonly device: string;
    readonly home: string;
    readonly approvalMode?: ApprovalMode;
    readonly now?: () => number;
    readonly emit?: (request: ConsentRequest) => void;
  }) {
    this.device = options.device;
    this.approvalMode = options.approvalMode ?? "ask";
    this.home = options.home;
    this.now = options.now ?? Date.now;
    this.emit = options.emit ?? (() => undefined);
    this.always = this.loadAlways();
  }

  private get grantsPath() {
    return NodePath.join(this.home, "grants.json");
  }

  private get auditPath() {
    return NodePath.join(this.home, "audit.jsonl");
  }

  private loadAlways(): Set<string> {
    try {
      const raw = JSON.parse(NodeFS.readFileSync(this.grantsPath, "utf8")) as { always?: string[] };
      return new Set(raw.always ?? []);
    } catch {
      return new Set();
    }
  }

  private saveAlways(): void {
    NodeFS.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(this.grantsPath, JSON.stringify({ always: [...this.always] }, null, 2), {
      mode: 0o600,
    });
    NodeFS.chmodSync(this.grantsPath, 0o600);
  }

  // `always` is per (device, app): it outlives threads. once/session grants are per thread and window.
  listAlways(): ReadonlyArray<string> {
    const prefix = `${this.device}|`;
    return [...this.always]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .sort();
  }

  revoke(appIds: ReadonlyArray<string>): number {
    let revoked = 0;
    for (const appId of appIds) {
      if (this.always.delete(this.alwaysKey({ appId }))) revoked++;
    }
    if (revoked > 0) this.saveAlways();
    return revoked;
  }

  private alwaysKey(c: Pick<ConsentCheck, "appId">) {
    return `${this.device}|${c.appId}`;
  }

  private threadKey(c: ConsentCheck) {
    return `${c.threadId}|${c.appId}|${c.windowId ?? "*"}|${c.reason}`;
  }

  private appThreadKey(c: ConsentCheck) {
    return `${c.threadId}|${c.appId}|*|${c.reason}`;
  }

  /** undefined when allowed; otherwise the outcome the tool returns. Allowing consumes a `once` grant. */
  check(c: ConsentCheck): ToolOutcome | undefined {
    const now = this.now();
    for (const key of [this.threadKey(c), this.appThreadKey(c)]) {
      if (this.once.delete(key)) return undefined;
      const session = this.sessions.get(key);
      if (!session) continue;
      if (now - session.lastUsed > SESSION_IDLE_MS || now - session.createdAt > SESSION_MAX_MS) {
        this.sessions.delete(key);
        continue;
      }
      if (session.deny)
        return { status: "blocked", message: `the user declined access to ${c.appId}` };
      session.lastUsed = now;
      return undefined;
    }
    const auto = c.autoApprove ?? this.approvalMode === "auto";
    if (auto && !AUTO_ASK_REASONS.has(c.reason)) return undefined;
    if (!ALWAYS_ASK_REASONS.has(c.reason) && this.always.has(this.alwaysKey(c))) return undefined;
    const existing = [...this.pending.values()].find(
      (p) =>
        p.threadId === c.threadId &&
        p.appId === c.appId &&
        p.windowId === c.windowId &&
        p.reason === c.reason,
    );
    const request: ConsentRequest = existing ?? {
      requestId: NodeCrypto.randomUUID(),
      device: this.device,
      threadId: c.threadId,
      appId: c.appId,
      ...(c.appName ? { appName: c.appName } : {}),
      ...(c.windowId !== undefined ? { windowId: c.windowId } : {}),
      reason: c.reason,
      createdAt: now,
    };
    if (!existing) {
      this.pending.set(request.requestId, request);
      this.emit(request);
    }
    return {
      status: "consent_required",
      requestId: request.requestId,
      device: this.device,
      appId: c.appId,
      ...(request.appName ? { appName: request.appName } : {}),
      ...(c.windowId !== undefined ? { windowId: c.windowId } : {}),
      reason: c.reason,
    };
  }

  respond(requestId: string, scope: ConsentScope): boolean {
    const request = this.pending.get(requestId);
    if (!request) return false;
    this.pending.delete(requestId);
    const alwaysAsk = ALWAYS_ASK_REASONS.has(request.reason);
    const effective: ConsentScope = alwaysAsk && scope !== "deny" ? "once" : scope;
    const now = this.now();
    if (effective === "once") {
      this.once.add(this.threadKey(request));
    } else if (effective === "session") {
      const key = alwaysAsk ? this.threadKey(request) : this.appThreadKey(request);
      this.sessions.set(key, { createdAt: now, lastUsed: now, deny: false });
    } else if (effective === "deny") {
      this.sessions.set(this.appThreadKey(request), { createdAt: now, lastUsed: now, deny: true });
    } else {
      this.always.add(this.alwaysKey(request));
      this.saveAlways();
    }
    this.audit({
      type: "consent",
      requestId,
      appId: request.appId,
      reason: request.reason,
      scope: effective,
      threadId: request.threadId,
    });
    return true;
  }

  list(): ReadonlyArray<ConsentRequest> {
    return [...this.pending.values()];
  }

  /** Forget this thread's pending requests and once/session grants. */
  dropThread(threadId: string): void {
    for (const [id, p] of this.pending) if (p.threadId === threadId) this.pending.delete(id);
    for (const key of this.once) if (key.startsWith(`${threadId}|`)) this.once.delete(key);
    for (const key of this.sessions.keys())
      if (key.startsWith(`${threadId}|`)) this.sessions.delete(key);
  }

  audit(entry: Record<string, unknown>): void {
    try {
      NodeFS.mkdirSync(this.home, { recursive: true, mode: 0o700 });
      NodeFS.appendFileSync(
        this.auditPath,
        `${JSON.stringify({ at: new Date(this.now()).toISOString(), ...entry })}\n`,
        { mode: 0o600 },
      );
    } catch {
      // The audit log never blocks an action.
    }
  }

  tailAudit(limit = 50): ReadonlyArray<Record<string, unknown>> {
    try {
      const lines = NodeFS.readFileSync(this.auditPath, "utf8")
        .trimEnd()
        .split("\n")
        .filter(Boolean);
      return lines.slice(-limit).map((line) => JSON.parse(line) as Record<string, unknown>);
    } catch {
      return [];
    }
  }
}
