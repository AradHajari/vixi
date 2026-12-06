import { describe, expect, it } from "vitest";
import { partialPatch } from "./partial.ts";
import {
  AUTO_ACTION_INFO, AUTO_ACTIONS, AUTO_ALLOW_VERSION, alwaysAsks, autoAllowed, autoAllowList, normalizeAutoAllow, DEFAULT_AUTO_ALLOW, loosensAutoAllow,
  APPROVAL_FLOORS, chooseCodingEngine, CONNECTIONS, DEFAULT_SETTINGS, edgePathAllowed, isStale, liveSubagents, nextFire, normalizeReviewMode, REVIEW_MODES,
  isBrowserOs, isChromiumOs, Platform, reviewModeInfo, Settings, TunnelFrame, ActivitySnapshot,
} from "./index";

describe("review mode (approvals)", () => {
  it("defaults to manual and accepts the three modes", () => {
    expect(DEFAULT_SETTINGS.reviewMode).toBe("auto");
    for (const m of ["manual", "smart", "auto"]) expect(Settings.parse({ ...DEFAULT_SETTINGS, reviewMode: m }).reviewMode).toBe(m);
  });
  it("migrates legacy values", () => {
    expect(Settings.parse({ ...DEFAULT_SETTINGS, reviewMode: "always" }).reviewMode).toBe("manual");
    expect(Settings.parse({ ...DEFAULT_SETTINGS, reviewMode: "actions" }).reviewMode).toBe("manual");
    expect(Settings.parse({ ...DEFAULT_SETTINGS, reviewMode: "never" }).reviewMode).toBe("auto");
    expect(partialPatch(Settings).strict().parse({ reviewMode: "never" })).toEqual({ reviewMode: "auto" });
    expect(normalizeReviewMode("toString")).toBe("toString");
  });
  it("rejects unknown values", () => {
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, reviewMode: "sometimes" }).success).toBe(false);
  });
  it("has UI metadata for every mode, and floors", () => {
    expect(REVIEW_MODES.map((r) => r.value)).toEqual(["manual", "smart", "auto"]);
    expect(reviewModeInfo("never").value).toBe("auto");
    expect(reviewModeInfo("bogus").value).toBe("manual");
    expect(APPROVAL_FLOORS.length).toBeGreaterThanOrEqual(3);
  });
});

const H = 3600_000;
const now = Date.parse("2026-10-15T20:00:00Z");
const base: ActivitySnapshot = {
  instanceId: "i1", at: new Date(now).toISOString(), lastUserActivityAt: new Date(now - 6 * H).toISOString(),
  activeRuns: 0, activeSubagents: 0, backgroundProcesses: 0, kanbanRunning: 0, browserBusy: false, voiceOpen: false,
  nextCronFireAt: null, pinnedAwakeUntil: null,
};

describe("isStale (B4)", () => {
  it("stale after 5h with nothing running", () => expect(isStale(base, now).stale).toBe(true));
  it("not stale at 4h59m", () => expect(isStale({ ...base, lastUserActivityAt: new Date(now - 5 * H + 60_000).toISOString() }, now).stale).toBe(false));
  it("foreground seen counts as activity", () => expect(isStale(base, now, now - H).reasons).toContain("recent_user_activity"));
  for (const [k, v, r] of [
    ["activeRuns", 1, "active_runs"], ["activeSubagents", 2, "active_subagents"], ["backgroundProcesses", 1, "background_processes"],
    ["kanbanRunning", 1, "kanban_running"], ["browserBusy", true, "browser_busy"], ["voiceOpen", true, "voice_open"],
  ] as const) {
    it(`blocks on ${k}`, () => expect(isStale({ ...base, [k]: v }, now).reasons).toEqual([r]));
  }
  it("pin in future blocks, past pin does not", () => {
    expect(isStale({ ...base, pinnedAwakeUntil: new Date(now + H).toISOString() }, now).reasons).toEqual(["pinned_awake"]);
    expect(isStale({ ...base, pinnedAwakeUntil: new Date(now - H).toISOString() }, now).stale).toBe(true);
  });
  it("cron within the 10 min guard blocks, later cron does not; the guard is a parameter", () => {
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    expect(isStale({ ...base, nextCronFireAt: at(9) }, now).reasons).toEqual(["cron_due"]);
    expect(isStale({ ...base, nextCronFireAt: at(10) }, now).reasons).toEqual(["cron_due"]);   // exactly at the guard
    expect(isStale({ ...base, nextCronFireAt: at(11) }, now).stale).toBe(true);
    expect(isStale({ ...base, nextCronFireAt: at(29) }, now, null, 5 * H, 30 * 60_000).reasons).toEqual(["cron_due"]); // the old 30 min
    expect(isStale({ ...base, nextCronFireAt: at(31) }, now, null, 5 * H, 30 * 60_000).stale).toBe(true);
  });
  it("a timed wake_me (nextWakeKind) is guarded like a cron and named wake_due", () => {
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    expect(isStale({ ...base, nextCronFireAt: at(5), nextWakeKind: "wake_me" }, now).reasons).toEqual(["wake_due"]);
    expect(isStale({ ...base, nextCronFireAt: at(5), nextWakeKind: "cron" }, now).reasons).toEqual(["cron_due"]);
    expect(isStale({ ...base, nextCronFireAt: at(12), nextWakeKind: "wake_me" }, now).stale).toBe(true);
    expect(nextFire({ nextCronFireAt: at(12), nextWakeKind: "wake_me" })).toEqual({ at: now + 12 * 60_000, kind: "wake_me" });
    expect(nextFire({ nextCronFireAt: at(12) })).toEqual({ at: now + 12 * 60_000, kind: "cron" }); // older images
    expect(nextFire({ nextCronFireAt: null, nextWakeKind: null })).toBeNull();
  });
  it("when the sleep hibernates (parkedMaySleep), parked helpers do not keep the instance awake; live ones (or unaccounted delegations) do", () => {
    const hib = { parkedMaySleep: true };
    expect(isStale({ ...base, activeSubagents: 2, helpers: { live: 0, parked: 2 } }, now, null, undefined, undefined, hib).stale).toBe(true);
    expect(isStale({ ...base, activeSubagents: 1, helpers: { live: 0, parked: 3 } }, now, null, undefined, undefined, hib).stale).toBe(true); // nested parked
    expect(isStale({ ...base, activeSubagents: 1, helpers: { live: 2, parked: 1 } }, now, null, undefined, undefined, hib).reasons).toEqual(["active_subagents"]);
    expect(isStale({ ...base, activeSubagents: 3, helpers: { live: 0, parked: 2 } }, now, null, undefined, undefined, hib).reasons).toEqual(["active_subagents"]); // a delegation outside swarm
    expect(liveSubagents({ activeSubagents: 2 }, hib)).toBe(2);                                          // older images: all count
    expect(ActivitySnapshot.parse({ ...base, nextWakeKind: "wake_me", helpers: { live: 1, parked: 2 } })).toMatchObject({ nextWakeKind: "wake_me", helpers: { live: 1, parked: 2 } });
    expect(() => ActivitySnapshot.parse({ ...base, helpers: { live: -1, parked: 0 } })).toThrow();
  });
  it("by default parked helpers keep the instance awake: a plain stop (SIGTERM) ends their threads (review #24)", () => {
    const parked = { ...base, activeSubagents: 2, helpers: { live: 0, parked: 2 } };
    expect(isStale(parked, now).reasons).toEqual(["active_subagents"]);
    expect(isStale(parked, now, null, undefined, undefined, {}).reasons).toEqual(["active_subagents"]);
    expect(isStale(parked, now, null, undefined, undefined, { parkedMaySleep: false }).reasons).toEqual(["active_subagents"]);
    expect(liveSubagents(parked)).toBe(2);
    expect(liveSubagents({ activeSubagents: 1, helpers: { live: 0, parked: 3 } })).toBe(3); // nested parked
    expect(liveSubagents({ activeSubagents: 3, helpers: { live: 1, parked: 1 } })).toBe(3); // a delegation outside swarm
    expect(liveSubagents({ activeSubagents: 0, helpers: { live: 0, parked: 0 } })).toBe(0);
    // Older images (no `helpers`): every subagent counts, whatever the option.
    expect(liveSubagents({ activeSubagents: 2 })).toBe(2);
    expect(isStale({ ...base, activeSubagents: 2 }, now).reasons).toEqual(["active_subagents"]);
    expect(isStale({ ...base, activeSubagents: 2 }, now, null, undefined, undefined, { parkedMaySleep: true }).reasons).toEqual(["active_subagents"]);
    expect(isStale(base, now).stale).toBe(true);
  });
  it("no activity record never sleeps on its own", () => expect(isStale({ ...base, lastUserActivityAt: null }, now).reasons).toEqual(["no_activity_record"]));
});

describe("ActivitySnapshot.boot (wake timing)", () => {

  it("compactionLimit defaults to 250_000 and validates bounds", () => {
    expect(DEFAULT_SETTINGS.compactionLimit).toBe(250_000);
    expect(Settings.parse({ ...DEFAULT_SETTINGS, compactionLimit: 400_000 }).compactionLimit).toBe(400_000);
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, compactionLimit: 50_000 }).success).toBe(false);
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, compactionLimit: 900_000 }).success).toBe(false);
  });
  it("accepts a snapshot with and without boot phases", () => {
    expect(ActivitySnapshot.parse(base)).toEqual(base);
    const boot = { containerMs: null, healthMs: 2100, gatewayWarmMs: 4300, sessionDbMs: 4400, readyMs: 4400, partial: false,
      steps: { imports: 1800, tools: 600, modelContext: 90, proxy: 120 } };
    expect(ActivitySnapshot.parse({ ...base, boot }).boot).toEqual(boot);
    expect(() => ActivitySnapshot.parse({ ...base, boot: { healthMs: "slow" } })).toThrow();
  });
});

describe("chooseCodingEngine (B9)", () => {
  it("only claude", () => expect(chooseCodingEngine({ claudeCode: true, codex: false, saved: null }).engine).toBe("claude_code"));
  it("only codex", () => expect(chooseCodingEngine({ claudeCode: false, codex: true, saved: null }).engine).toBe("codex"));
  it("neither", () => expect(chooseCodingEngine({ claudeCode: false, codex: false, saved: null }).engine).toBe("hermes"));
  it("both, unsaved asks once", () => expect(chooseCodingEngine({ claudeCode: true, codex: true, saved: null }).needsChoice).toBe(true));
  it("both, saved codex", () => expect(chooseCodingEngine({ claudeCode: true, codex: true, saved: "codex" })).toEqual({ engine: "codex", needsChoice: false }));
  it("default broken falls back to other", () => expect(chooseCodingEngine({ claudeCode: true, codex: true, saved: "codex", broken: ["codex"] }))
    .toEqual({ engine: "claude_code", needsChoice: false, fallbackFrom: "codex" }));
  it("both broken falls back to hermes", () => expect(chooseCodingEngine({ claudeCode: true, codex: true, saved: "codex", broken: ["codex", "claude_code"] }).engine).toBe("hermes"));
  it("per-request override", () => expect(chooseCodingEngine({ claudeCode: true, codex: true, saved: "claude_code", override: "codex" }).engine).toBe("codex"));
});

describe("edge paths", () => {
  it("allows sessions and runs", () => {
    expect(edgePathAllowed("/api/sessions")).toBe(true);
    expect(edgePathAllowed("/api/sessions/abc/chat/stream")).toBe(true);
    expect(edgePathAllowed("/v1/runs/r1/events")).toBe(true);
  });
  it("blocks others and traversal", () => {
    expect(edgePathAllowed("/api/config")).toBe(false);
    expect(edgePathAllowed("/api/sessionsX")).toBe(false);
    expect(edgePathAllowed("/api/sessions/../config")).toBe(false);
  });
});

describe("frames + connections", () => {
  it("parses tunnel frames", () => {
    expect(TunnelFrame.parse({ t: "req", id: "1", method: "GET", path: "/health", headers: {} }).t).toBe("req");
    expect(() => TunnelFrame.parse({ t: "nope" })).toThrow();
  });
  it("connections include Claude Code and Codex with unique ids", () => {
    const ids = CONNECTIONS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["claude_code", "codex", "google", "spotify", "github", "computers"]));
  });
  it("browser connections and pairing os classification (docs/BROWSER.md)", () => {
    expect(CONNECTIONS.filter((c) => c.auth === "extension").map((c) => c.id)).toEqual(["chrome", "safari"]);
    for (const os of ["chrome", "Edge", "brave", "arc", "chromium", "safari", "firefox"]) expect(isBrowserOs(os)).toBe(true);
    for (const os of ["macos", "linux", "windows", "", null]) expect(isBrowserOs(os)).toBe(false);
    expect(isChromiumOs("brave")).toBe(true);
    expect(isChromiumOs("safari")).toBe(false);
    expect(Platform.parse("browser")).toBe("browser");
  });
});

describe("auto mode allow-list (docs/AUTO-MODE.md)", () => {
  // Opt-in era list (before 2026-11-09): only the everyday actions on.
  const optIn = { all: false, actions: Object.fromEntries(AUTO_ACTIONS.map((k) => [k, k === "quit_close" || k === "submit_forms"])) as Record<(typeof AUTO_ACTIONS)[number], boolean> };
  it("defaults allow every action, including ones added later (owner policy 2026-11-09)", () => {
    expect(DEFAULT_AUTO_ALLOW.all).toBe(true);
    // ...except paying: every payment waits for the user's own device approval (owner rule 2026-11-22)
    expect(Object.entries(DEFAULT_AUTO_ALLOW.actions).filter(([, on]) => !on).map(([k]) => k)).toEqual(["payments"]);
    expect(DEFAULT_AUTO_ALLOW.v).toBe(AUTO_ALLOW_VERSION);
    expect(autoAllowList(DEFAULT_AUTO_ALLOW)).toEqual(AUTO_ACTIONS.filter((k) => k !== "payments"));
    expect(DEFAULT_SETTINGS.autoAllow).toEqual(DEFAULT_AUTO_ALLOW);
    expect(AUTO_ACTION_INFO.map((i) => i.key).sort()).toEqual([...AUTO_ACTIONS].sort());
  });
  it("switches are opt-outs: turning all off keeps every action on until one is turned off", () => {
    const allOff = { ...DEFAULT_AUTO_ALLOW, all: false };
    expect(autoAllowList(allOff)).toEqual(AUTO_ACTIONS.filter((k) => k !== "payments"));
    expect(autoAllowList({ ...allOff, actions: { ...allOff.actions, uploads: false } })).not.toContain("uploads");
  });
  it("all expands to every action but paying, which is never allowed without the user's device (2026-11-22)", () => {
    expect(autoAllowList({ ...optIn, all: true })).toEqual(AUTO_ACTIONS.filter((k) => k !== "payments"));
    const stored = { all: true, actions: { ...optIn.actions, payments: true } };
    expect(autoAllowed(stored, "payments")).toBe(false);
    expect(autoAllowed({ all: false, actions: { ...optIn.actions, payments: true } }, "payments")).toBe(false);
    expect(autoAllowList({ all: false, actions: { ...optIn.actions, payments: true } })).not.toContain("payments");
    expect(normalizeAutoAllow(stored).actions.payments).toBe(false);
    expect(alwaysAsks("payments")).toBe(true);
    expect(loosensAutoAllow(optIn, { ...optIn, actions: { ...optIn.actions, payments: true } })).toBe(false);
  });
  it("loosening is detected, tightening is not", () => {
    const on = { ...optIn, actions: { ...optIn.actions, passwords: true } };
    expect(loosensAutoAllow(optIn, on)).toBe(true);
    expect(loosensAutoAllow(on, optIn)).toBe(false);
    expect(loosensAutoAllow(optIn, { ...optIn, all: true })).toBe(true);
    expect(loosensAutoAllow({ ...optIn, all: true }, optIn)).toBe(false);
    expect(loosensAutoAllow(DEFAULT_AUTO_ALLOW, { ...DEFAULT_AUTO_ALLOW, all: false })).toBe(false);
  });
  it("Settings parses with and rejects bad autoAllow", () => {
    expect(Settings.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, autoAllow: { all: false, actions: {} } }).success).toBe(false);
  });
});
