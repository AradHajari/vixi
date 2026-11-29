import { describe, expect, it } from "vitest";
import { applySessionActivity, type Session, type ToolCall } from "@hermes/client";
import {
  dedupeThought,
  failureReason, failureKind, plainFailure, isQuietCommand, missingTool,
  callCopyText, isPinned, callLabel, cleanSummary, dateGroup, faviconUrl, filterSessions, groupDuration, groupSessions, prettyJson, promptBefore, revealStep,
  runningCall, sessionTime, snapToWord, workedFor,
} from "./chat-ui";

const at = (y: number, mo: number, d: number, h = 12) => new Date(y, mo - 1, d, h).getTime();
const NOW = at(2026, 10, 16, 15);

describe("chat list grouping", () => {
  it("reads seconds, ms and ISO times", () => {
    expect(sessionTime({ last_active: 1_700_000_000 })).toBe(1_700_000_000_000);
    expect(sessionTime({ started_at: 1_700_000_000_123 })).toBe(1_700_000_000_123);
    expect(sessionTime({ last_active: "2026-10-16T10:00:00Z" })).toBe(Date.parse("2026-10-16T10:00:00Z"));
    expect(sessionTime({})).toBe(0);
    expect(sessionTime({ last_active: "nope" })).toBe(0);
  });

  it("buckets by local calendar day", () => {
    expect(dateGroup(at(2026, 10, 16, 0), NOW)).toBe("Today");
    expect(dateGroup(at(2026, 10, 15, 23), NOW)).toBe("Yesterday");
    expect(dateGroup(at(2026, 10, 15, 0), NOW)).toBe("Yesterday");
    expect(dateGroup(at(2026, 10, 14, 23), NOW)).toBe("Previous 7 days");
    expect(dateGroup(at(2026, 10, 9, 1), NOW)).toBe("Previous 7 days");
    expect(dateGroup(at(2026, 10, 8, 23), NOW)).toBe("Older");
    expect(dateGroup(0, NOW)).toBe("Older");
  });

  it("groups newest first and drops empty groups", () => {
    const list = [
      { id: "old", last_active: at(2026, 9, 1) },
      { id: "t1", last_active: at(2026, 10, 16, 9) },
      { id: "y", last_active: at(2026, 10, 15) },
      { id: "t2", last_active: at(2026, 10, 16, 14) },
    ];
    const g = groupSessions(list, NOW);
    expect(g.map((x) => x.label)).toEqual(["Today", "Yesterday", "Older"]);
    expect(g[0]!.items.map((s) => s.id)).toEqual(["t2", "t1"]);
  });

  it("filters by every word, ignoring case and accents", () => {
    const list = [{ id: "a", title: "Flight to Lisbon" }, { id: "b", title: "Café plans", preview: "coffee with Sam" }, { id: "c", title: null }];
    expect(filterSessions(list, "").length).toBe(3);
    expect(filterSessions(list, "lisbon").map((s) => s.id)).toEqual(["a"]);
    // A continued chat matches on its own words, never on the [VIXI CONTINUE] background block (r2-chat-ui item 7).
    const cont = [{ id: "c", title: null, preview: "[VIXI CONTINUE]\nEarlier chat: Tokyo food tour\n## Goal\nramen\n[/VIXI CONTINUE]\n\nNow book the hotel", started_at: 1 }];
    expect(filterSessions(cont as never, "ramen")).toEqual([]);
    expect(filterSessions(cont as never, "tokyo")).toEqual([]);
    expect(filterSessions(cont as never, "book hotel").map((s) => s.id)).toEqual(["c"]);
    expect(filterSessions(list, "cafe sam").map((s) => s.id)).toEqual(["b"]);
    expect(filterSessions(list, "cafe lisbon")).toEqual([]);
  });
});

describe("smooth reveal pacing", () => {
  it("never overshoots and stops at the target", () => {
    expect(revealStep(10, 10, 16, false)).toBe(10);
    expect(revealStep(12, 10, 16, false)).toBe(10);
    expect(revealStep(0, 3, 1000, false)).toBe(3);
  });

  it("advances at least one char per frame and not at all without time", () => {
    expect(revealStep(0, 100, 0, false)).toBe(0);
    expect(revealStep(0, 1, 1, false)).toBe(1);
  });

  it("speeds up with the backlog so a burst spreads over a few frames", () => {
    const small = revealStep(0, 20, 16, false);
    const big = revealStep(0, 400, 16, false);
    expect(big).toBeGreaterThan(small * 5);
    // A 400-char burst is not shown in one frame…
    expect(big).toBeLessThan(400 * 0.1);
    // …but at least half is visible after 0.5 s and 98% after 2 s at 60 fps.
    let s = 0; for (let i = 0; i < 30; i++) s = revealStep(s, 400, 16.7, false);
    expect(s).toBeGreaterThan(200);
    for (let i = 30; i < 120; i++) s = revealStep(s, 400, 16.7, false);
    expect(s).toBeGreaterThan(392);
  });

  it("catches up within 1.2 s once the run ended", () => {
    let s = 0; for (let i = 0; i < 72; i++) s = revealStep(s, 2000, 16.7, true);
    expect(s).toBeGreaterThan(1990);
  });

  it("clamps a long stall to one 100 ms step", () => {
    expect(revealStep(0, 10_000, 5000, false)).toBeLessThan(revealStep(0, 10_000, 101, false) + 1);
  });

  it("snaps to whole words", () => {
    const t = "Hello wonderful world";
    expect(snapToWord(t, 0)).toBe(0);
    expect(snapToWord(t, 2)).toBe(5);
    expect(snapToWord(t, 5)).toBe(5);
    expect(snapToWord(t, 8)).toBe(15);
    expect(snapToWord(t, 99)).toBe(t.length);
    expect(snapToWord("x".repeat(50), 1, 12)).toBe(13);
  });
});

const call = (p: Partial<ToolCall>): ToolCall => ({ id: "c", name: "web_search", args: { query: "bikes" }, preview: null, status: "done", startedAt: 1000, endedAt: 3000, textOffset: 0, ...p });

describe("thread helpers", () => {
  it("worked for: spans the turn and its tools, hides sub-second turns", () => {
    expect(workedFor({ startedAt: 0, endedAt: 12_000, tools: [] })).toBe("Worked for 12s");
    expect(workedFor({ startedAt: 5000, endedAt: 6000, tools: [call({ startedAt: 1000, endedAt: 2000 })] })).toBe("Worked for 5s");
    expect(workedFor({ startedAt: 0, endedAt: 400, tools: [] })).toBe("");
    expect(workedFor({ tools: [] })).toBe("");
  });

  it("group duration uses now while running", () => {
    expect(groupDuration([call({}), call({ startedAt: 2000, endedAt: 7000 })])).toBe("6s");
    expect(groupDuration([call({ status: "running", endedAt: null })], 4000)).toBe("3s");
    expect(groupDuration([call({ startedAt: null, endedAt: null })])).toBe("");
  });

  it("finds the running call", () => {
    expect(runningCall([call({ id: "a" }), call({ id: "b", status: "running" })])?.id).toBe("b");
    expect(runningCall([call({})])).toBeNull();
  });

  it("pretty JSON shortens data URLs and clips", () => {
    const s = prettyJson({ img: "data:image/png;base64," + "A".repeat(5000) });
    expect(s).toContain("KB)");
    expect(s.length).toBeLessThan(200);
    expect(prettyJson({ a: "x".repeat(100) }, 20).endsWith("…")).toBe(true);
  });

  it("copy text has the label, args and result", () => {
    const t = callCopyText(call({ result: { json: { ok: true } } }));
    expect(t).toContain("Searched the web “bikes”");
    expect(t).toContain('"query": "bikes"');
    expect(t).toContain('"ok": true');
  });

  it("drops placeholder previews", () => {
    expect(callLabel(call({ name: "terminal", args: null, preview: "terminal(…)" })).target).toBeUndefined();
    expect(callLabel(call({ name: "terminal", args: { command: "ls" } })).target).toBe("ls");
    // A refused computer call reads as an attempt (QA #65); a done one keeps the past tense.
    expect(callLabel(call({ name: "computer_use", args: { action: "launch_app" }, status: "failed" })).label).toBe("Couldn’t open an app on your computer");
    expect(callLabel(call({ name: "computer_use", args: { action: "launch_app" }, status: "done" })).label).toBe("Opened an app on your computer");
    expect(cleanSummary("Ran a command terminal(…)")).toBe("Ran a command");
    expect(cleanSummary("Ran a command terminal(…) and searched the web")).toBe("Ran a command and searched the web");
  });

  it("favicon url from host", () => {
    expect(faviconUrl("https://www.theverge.com/x")).toBeNull();   // no third-party favicon service
    expect(faviconUrl("")).toBeNull();
  });

  it("retry resends the prompt before the turn", () => {
    const ms = [{ id: "u1", role: "user" as const, content: "one" }, { id: "a1", role: "assistant" as const, content: "" }, { id: "u2", role: "user" as const, content: "two" }, { id: "a2", role: "assistant" as const, content: "" }];
    expect(promptBefore(ms, "a2")).toBe("two");
    expect(promptBefore(ms, "a1")).toBe("one");
    expect(promptBefore(ms, "u1")).toBeNull();
  });
});

describe("fromHistory hides platform-injected prompts", () => {
  it("drops the delegation banner and the cron instructions, keeps real user messages", async () => {
    const { fromHistory } = await import("./chat");
    const out = fromHistory([
      { id: 1, role: "user", content: "[IMPORTANT: You are running as a scheduled cron job. DELIVERY: ...]" },
      { id: 2, role: "assistant", content: "Time to stretch!" },
      { id: 3, role: "user", content: "[ASYNC DELEGATION BATCH COMPLETE 3 tasks]" },
      { id: 4, role: "user", content: "thanks" },
    ] as never);
    expect(out.map((m) => [m.role, m.content])).toEqual([["assistant", "Time to stretch!"], ["user", "thanks"]]);
  });
});


describe("failureReason", () => {
  const call = (over: Record<string, unknown>) => ({ id: "1", name: "computer_use", args: null, preview: null, status: "failed", startedAt: 1, endedAt: 2, textOffset: 0, ...over }) as never;
  it("shows the node's code and message", () => {
    expect(failureReason(call({ result: { json: { ok: false, error: { code: "sheet_open", message: "a sheet is open" } } } }))).toBe("sheet_open: a sheet is open");
  });
  it("reads a refusal and a no_effect result, and nothing for a call that did not fail", () => {
    expect(failureReason(call({ result: { json: { ok: true, result: { ok: false, code: "no_effect", hint: "use the token" } } } }))).toContain("no_effect");
    expect(failureReason(call({ status: "done" }))).toBeNull();
    expect(failureReason(call({ error: "boom" }))).toBe("boom");
  });
});

describe("run outcomes in history (BUG-CHAT-3)", () => {
  const T = 1_793_287_308_000;
  const prompt = "Use the terminal tool to run exactly: `sleep 45`";
  const call = { id: "toolu_1", call_id: "toolu_1", type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: "sleep 45" }) } };
  const stopped = { runId: "r1", state: "cancelled" as const, userText: prompt, startedAt: T, endedAt: T + 9700, stoppedCalls: ["toolu_1"] };

  it("a stopped step the transcript never stored is drawn from the outcome; a non-zero exit reads failed", async () => {
    const { fromHistory } = await import("./chat");
    const o = { ...stopped, stoppedCalls: ["toolu_9"], stoppedSteps: [{ callId: "toolu_9", name: "terminal", args: { command: "sleep 600" }, preview: "sleep 600", startedAt: T + 2000 }] };
    const out = fromHistory([{ role: "user", content: prompt, timestamp: T / 1000 }], [o]);
    expect(out.map((m) => m.status)).toEqual(["done", "stopped"]);
    expect(out[1]!.tools).toHaveLength(1);
    expect(out[1]!.tools[0]).toMatchObject({ name: "terminal", callId: "toolu_9", status: "failed", stopped: true });
    const failed = fromHistory([
      { role: "user", content: "list it", timestamp: T / 1000 },
      { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 1 },
      { role: "tool", tool_call_id: "toolu_1", content: JSON.stringify({ output: "ls: nope", exit_code: 2, error: null }) },
      { role: "assistant", content: "Missing.", timestamp: T / 1000 + 3 },
    ]);
    expect(failed[1]!.tools[0]).toMatchObject({ status: "failed" });
    expect(failed[1]!.status).toBe("done");
  });

  it("a stopped turn stays Stopped after a reload, and its killed call reads Stopped (not a green success)", async () => {
    const { fromHistory } = await import("./chat");
    const msgs = [
      { role: "user", content: prompt, timestamp: T / 1000 },
      { role: "assistant", content: "", tool_calls: [call], timestamp: T / 1000 + 2 },
      { role: "user", content: "ls", timestamp: T / 1000 + 60 },
      { role: "assistant", content: "done", timestamp: T / 1000 + 62 },
    ];
    const before = fromHistory(msgs);
    expect(before[1]!.status).toBe("stopped");   // no run record: the transcript's unanswered call still shows the Stop
    expect(before[1]!.tools[0]).toMatchObject({ status: "failed", stopped: true });
    const out = fromHistory(msgs, [stopped]);
    expect(out.map((m) => [m.role, m.status])).toEqual([["user", "done"], ["assistant", "stopped"], ["user", "done"], ["assistant", "done"]]);
    expect(out[1]!.tools[0]).toMatchObject({ callId: "toolu_1", status: "failed", stopped: true });
    expect(out[1]!.endedAt).toBe(T + 9700);
  });

  it("a failed outcome renders as an error with its reason", async () => {
    const { fromHistory } = await import("./chat");
    const out = fromHistory([
      { role: "user", content: "go", timestamp: T / 1000 },
      { role: "assistant", content: "Working on it", tool_calls: [call], timestamp: T / 1000 + 1 },
    ], [{ ...stopped, userText: "go", state: "failed", stoppedCalls: [], error: "Model unavailable" }]);
    expect(out[1]).toMatchObject({ status: "error", error: "Model unavailable" });
    expect(out[1]!.tools[0]).toMatchObject({ status: "failed" });
    expect(out[1]!.tools[0]!.stopped).toBeUndefined();
  });

  it("a turn stopped before anything was stored still says Stopped under the prompt", async () => {
    const { fromHistory } = await import("./chat");
    const out = fromHistory([{ role: "user", content: prompt, timestamp: T / 1000 }], [stopped]);
    expect(out.map((m) => [m.role, m.status, m.content])).toEqual([["user", "done", prompt], ["assistant", "stopped", ""]]);
  });

  it("live: run.cancelled right after the killed call's tool.failed marks it stopped", async () => {
    const { applyChatEvent } = await import("./chat");
    const now = T + 9000;
    let m = { id: "a", role: "assistant" as const, content: "", tools: [] as ToolCall[], status: "streaming" as const };
    let u = applyChatEvent(m, { type: "tool.started", name: "terminal", raw: { tool_call_id: "c1" } } as never, T);
    u = applyChatEvent(u, { type: "tool.failed", name: "terminal", raw: { tool_call_id: "c1" } } as never, now - 200);
    u = applyChatEvent(u, { type: "run.cancelled", raw: {} } as never, now);
    expect(u.status).toBe("stopped");
    expect(u.tools[0]).toMatchObject({ status: "failed", stopped: true });
    // a real failure well before the Stop stays a failure
    m = { ...m, tools: [] };
    let v = applyChatEvent(m, { type: "tool.started", name: "terminal", raw: { tool_call_id: "c2" } } as never, T);
    v = applyChatEvent(v, { type: "tool.failed", name: "terminal", raw: { tool_call_id: "c2" } } as never, now - 10_000);
    v = applyChatEvent(v, { type: "run.cancelled", raw: {} } as never, now);
    expect(v.tools[0]!.stopped).toBeUndefined();
  });

  it("live: the tab that pressed Stop (stream closed before run.cancelled) reads Stopped, not Failed", async () => {
    const { applyChatEvent, stopTurn } = await import("./chat");
    const now = T + 9000;
    const m = { id: "a", role: "assistant" as const, content: "", tools: [] as ToolCall[], status: "streaming" as const };
    let u = applyChatEvent(m, { type: "tool.started", name: "read_file", raw: { tool_call_id: "c0" } } as never, T);
    u = applyChatEvent(u, { type: "tool.failed", name: "read_file", raw: { tool_call_id: "c0" } } as never, T + 1000);
    u = applyChatEvent(u, { type: "tool.started", name: "terminal", raw: { tool_call_id: "c1" } } as never, T + 2000);
    // The abort lands while the command still runs: no tool.failed / run.cancelled ever reach this tab.
    const s = stopTurn(u, now);
    expect(s.status).toBe("stopped");
    expect(s.endedAt).toBe(now);
    expect(s.tools[1]).toMatchObject({ status: "failed", stopped: true, endedAt: now });
    expect(s.tools[0]!.stopped).toBeUndefined();   // the earlier real failure stays red
    // Its tool.failed arrived just before the abort: still Stopped.
    const f = applyChatEvent(u, { type: "tool.failed", name: "terminal", raw: { tool_call_id: "c1" } } as never, now - 150);
    expect(stopTurn(f, now).tools[1]).toMatchObject({ status: "failed", stopped: true });
  });
});

describe("a chat that arrives through session.activity", () => {
  // rc-platform-f7: a reminder's chat arrives idle (no run), the row had no time, and the sidebar listed it under "Older" at the bottom.
  const old: Session = { id: "old", title: "Last week", last_active: at(2026, 10, 12) / 1000 };
  const idle = { runId: null, runState: "idle", lastSeq: 0, title: "Stretch" };

  it("an idle new row (a reminder) is Today and first, with or without control's lastActive", () => {
    for (const a of [{ sessionId: "cron_1", ...idle }, { sessionId: "cron_1", ...idle, lastActive: NOW - 2000 }]) {
      const list = applySessionActivity([old], a, NOW);
      const groups = groupSessions(list, NOW);
      expect(groups[0]).toMatchObject({ label: "Today" });
      expect(groups[0]!.items.map((x) => x.id)).toEqual(["cron_1"]);
      expect(groups.at(-1)!.items.map((x) => x.id)).toEqual(["old"]);
    }
  });

  it("an old chat reported by control keeps its real time (a rename does not move it to Today)", () => {
    const list = applySessionActivity([], { sessionId: "far", ...idle, lastActive: at(2026, 9, 1) }, NOW);
    expect(groupSessions(list, NOW)[0]!.label).toBe("Older");
  });

  it("a later frame never moves a known row's time backwards", () => {
    const row: Session = { id: "a", last_active: NOW / 1000 };
    expect(applySessionActivity([row], { sessionId: "a", ...idle, lastActive: NOW - 60_000 }, NOW)[0]!.last_active).toBe(NOW / 1000);
    expect(applySessionActivity([row], { sessionId: "a", ...idle, lastActive: NOW + 5000 }, NOW)[0]!.last_active).toBe((NOW + 5000) / 1000);
  });
});

describe("internal subagent chats (QA-022)", () => {
  const list = [
    { id: "real", title: "Canadian economy analysis", last_active: NOW / 1000 },
    { id: "kid", title: "Subagent: RUN CONTEXT (run run_1; you are member sa-0)", last_active: NOW / 1000 },
    { id: "kid2", title: " subagent: other", preview: "x", last_active: NOW / 1000 },
  ];
  it("never groups or searches them", () => {
    expect(groupSessions(list, NOW).flatMap((g) => g.items.map((s) => s.id))).toEqual(["real"]);
    expect(filterSessions(list, "").map((s) => s.id)).toEqual(["real"]);
    expect(filterSessions(list, "run context").map((s) => s.id)).toEqual([]);
    expect(filterSessions(list, "subagent").map((s) => s.id)).toEqual([]);
  });
});

describe("isPinned", () => {
  it("reads the instance's flag (true or 1)", () => {
    expect(isPinned({ pinned: true })).toBe(true);
    expect(isPinned({ pinned: 1 })).toBe(true);
    expect(isPinned({ pinned: false })).toBe(false);
    expect(isPinned({ pinned: 0 })).toBe(false);
    expect(isPinned({})).toBe(false);
  });
});

describe("loadSidebarSessions (the sidebar on non-chat pages)", async () => {
  const { loadSidebarSessions } = await import("./chat-ui");
  const src = (ctl: string[] | Error, merged: string[]) => {
    const calls: string[] = [];
    return { calls, controlSessions: async () => { calls.push("ctl"); if (ctl instanceof Error) throw ctl; return ctl; }, sessions: async () => { calls.push("merged"); return merged; } };
  };
  it("uses the merged instance + control list whenever the instance runs, even when the index has rows", async () => {
    const s = src(["a"], ["a", "b", "c"]);
    expect(await loadSidebarSessions(s, true)).toEqual(["a", "b", "c"]);
    expect(s.calls).toEqual(["merged"]);
  });
  it("falls back to the index when the merge fails while running", async () => {
    const s = { controlSessions: async () => ["x"], sessions: async () => { throw new Error("502"); } };
    expect(await loadSidebarSessions(s, true)).toEqual(["x"]);
  });
  it("never wakes the instance when it is not running", async () => {
    const s = src([], ["x"]);
    expect(await loadSidebarSessions(s, false)).toEqual([]);
    expect(s.calls).toEqual(["ctl"]);
    await expect(loadSidebarSessions(src(new Error("502"), []), false)).rejects.toThrow("502");
  });
});

describe("dedupeThought", () => {
  it("drops repeated paragraphs, keeps order", () => {
    expect(dedupeThought("A one.\n\nB two.\n\nA  one.\n\nC.\n\nb two.")).toBe("A one.\n\nB two.\n\nC.");
    expect(dedupeThought("single")).toBe("single");
  });
});

describe("failed attempts read as plain sentences (cs-fix2)", () => {
  const f = (o: Partial<ToolCall>): ToolCall => ({ id: "c", name: "terminal", args: {}, status: "failed", ...o } as ToolCall);
  it("names the cause, never the raw text", () => {
    expect(failureKind(f({ name: "browser_exec", result: { text: "Failed: The local browser could not be started: browser.executable_path is set to /opt/x" } }))).toBe("browser");
    expect(failureKind(f({ result: { json: { exit_code: 6, stderr: "curl: (6) Could not resolve host: exmaple.com" } } }))).toBe("site");
    expect(failureKind(f({ result: { json: { exit_code: 60, stderr: "curl: (60) SSL certificate problem" } } }))).toBe("site");
    expect(failureKind(f({ error: "request timed out" }))).toBe("timeout");
    expect(failureKind(f({ name: "user_browser_open", result: { json: { ok: false, error: { code: "unreachable", message: "The site didn't load" } } } }))).toBe("site");
    expect(failureKind(f({ result: { json: { exit_code: 127, stderr: "bash: pdftoppm: command not found" } } }))).toBe("tool");
    expect(failureKind(f({ status: "done" }))).toBeNull();
    expect(plainFailure(f({ error: "weird_code at /usr/lib/x.py line 3" }))).toBeNull();
    expect(plainFailure(f({ error: "No seats left on that flight" }))).toEqual({ text: "No seats left on that flight" });
  });
  it("folds a missing-tool command and a plain curl read into steps; a real failed run keeps its card", () => {
    expect(missingTool(f({ result: { json: { exit_code: 1, stderr: "ModuleNotFoundError: No module named 'fitz'" } } }))).toBe(true);
    expect(isQuietCommand(f({ args: { command: "pdftoppm a.pdf b" }, result: { json: { exit_code: 127, stderr: "pdftoppm: command not found" } } }))).toBe(true);
    expect(isQuietCommand(f({ status: "done", args: { command: "curl -sL https://example.com" }, result: { json: { exit_code: 0, stdout: "x" } } }))).toBe(true);
    expect(isQuietCommand(f({ status: "done", args: { command: "curl -o a.zip https://example.com/a.zip" } }))).toBe(false);
    expect(isQuietCommand(f({ args: { command: "pytest -q" }, result: { json: { exit_code: 1, stdout: "1 failed" } } }))).toBe(false);
    expect(isQuietCommand(f({ status: "running", args: { command: "curl https://example.com" } }))).toBe(false);
    expect(isQuietCommand(f({ status: "done", args: { command: "curl https://example.com" } }), { state: "approved" })).toBe(false);
  });
  it("a browser script whose preview is its code is labelled by the action", () => {
    const l = callLabel({ id: "b", name: "browser_exec", args: { code: 'ensure_real_tab()\nnew_tab("https://example.com")' }, preview: 'ensure_real_tab() new_tab("https://example.com") wait_for_load()', status: "done" } as unknown as ToolCall);
    expect(l).toEqual({ label: "Opened", target: "example.com" });
  });
});
