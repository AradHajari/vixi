import { describe, expect, it } from "vitest";
import { createSseParser, toChatEvent, type ChatEvent } from "@hermes/client";
import { alignRunStart, applyChatEvent, contentText, runError, RUN_FAILED_TEXT, fromHistory, markInterrupted, mergeTranscript, setApprovalState, settle, toolLabel, turnParts, type UiMessage } from "./chat";
import { browserDeviceLabel, browserName, connectionLabel, keepAwakeUntil, money, relativeTime, safeNext, serviceName, sessionTitle } from "./format";
import { webDeviceName } from "./hermes";
import { localStore } from "./store";

const blank = (): UiMessage => ({ id: "a", role: "assistant", content: "", tools: [], status: "streaming" });
const run = (events: ChatEvent[]) => events.reduce(applyChatEvent, blank());

describe("chat reducer", () => {
  it("accumulates deltas and tool steps from a real SSE stream", () => {
    const evs: ChatEvent[] = [];
    const p = createSseParser((e) => evs.push(toChatEvent(e)));
    p.push('event: tool.started\ndata: {"tool_name":"web_search"}\n\nevent: assistant.delta\ndata: {"delta":"Hel"}\n\n');
    p.push('event: tool.completed\ndata: {"tool_name":"web_search"}\n\nevent: assistant.delta\ndata: {"delta":"lo"}\n\nevent: run.completed\ndata: {}\n\n');
    p.end();
    const m = run(evs);
    expect(m.content).toBe("Hello");
    expect(m.status).toBe("done");
    expect(m.tools).toMatchObject([{ name: "web_search", status: "done" }]);
  });

  it("collects approval cards once, and expires unanswered ones when the run ends", () => {
    const req = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r1", request_id: "q1", command: "rm -rf build", description: "recursive delete", choices: ["once", "always", "deny"] }) });
    let m = run([req, req]);
    expect(m.approvals).toMatchObject([{ runId: "r1", requestId: "q1", command: "rm -rf build", state: "pending", choices: ["once", "deny"] }]);   // a delete is sensitive: no permanent "always" (shapeApprovalRequest)
    const answered = setApprovalState(m, { runId: "r1", requestId: "q1" }, "approved");
    expect(applyChatEvent(answered, { type: "run.completed", raw: {} }).approvals![0]!.state).toBe("approved");
    m = applyChatEvent(m, { type: "run.cancelled", raw: {} });
    expect(m.approvals![0]!.state).toBe("expired");
  });

  it("matches completions to the oldest running step of the same name", () => {
    const m = run([
      { type: "tool.started", name: "terminal", raw: {} }, { type: "tool.started", name: "terminal", raw: {} },
      { type: "tool.failed", name: "terminal", raw: {} },
    ]);
    expect(m.tools.map((t) => t.status)).toEqual(["failed", "running"]);
  });

  it("run.failed marks error and settles running steps", () => {
    const m = run([{ type: "tool.started", name: "x", raw: {} }, { type: "run.failed", raw: { error: "boom" } }]);
    expect(m).toMatchObject({ status: "error", error: "boom" });
    expect(m.tools[0]!.status).toBe("failed");
  });

  it("run.failed shows Hermes' own reason", () => {
    expect(run([{ type: "run.failed", raw: { messages: [{ role: "assistant", content: "Your request was not processed." }] } }]).error).toBe("Your request was not processed.");
    expect(run([{ type: "run.failed", raw: { error: { message: "rate limited" } } }]).error).toBe("rate limited");
    expect(run([{ type: "run.failed", raw: {} }]).error).toBe("The run failed.");
  });
  it("run.failed plan_limit keeps the server's reason (why it stopped, when it resets) and marks the plans action (QA-014)", () => {
    const msg = "You've used today's AI allowance on the Free plan, so Vixi stopped this chat and its helpers. It resets in about 2 h.";
    const m = run([{ type: "tool.started", name: "delegate_task", raw: {} }, { type: "run.failed", raw: { code: "plan_limit", error: msg } }]);
    expect(m.status).toBe("error");
    expect(m.error).toBe(msg);
    expect(m.errorCode).toBe("plan_limit");
    expect(run([{ type: "run.failed", raw: { code: "interrupted" } }]).errorCode).toBeUndefined();
  });
  it("run.failed with a known code shows its plain text; agent_error and unknown codes keep the server's words", () => {
    for (const code of ["node_offline", "instance_restarted", "interrupted", "run_lost", "connection_lost"])
      expect(runError({ code, error: "server wording" })).toBe(RUN_FAILED_TEXT[code]);
    expect(runError({ code: "node_offline" })).toBe("Your computer went offline.");
    expect(runError({ code: "agent_error", error: "model exploded" })).toBe("model exploded");
    expect(runError({ code: "agent_error" })).toBe("Something went wrong.");
    expect(runError({ code: "brand_new_code", error: "Server says no." })).toBe("Server says no.");
    expect(runError(toChatEvent({ event: "error", data: JSON.stringify({ message: "boom" }) }).raw)).toBe("boom");
    expect(run([{ type: "tool.started", name: "x", raw: {} }, { type: "run.failed", raw: { code: "run_lost" } }]).status).toBe("error");
  });

  it("run.completed uses final_response when no deltas arrived", () => {
    expect(run([{ type: "run.completed", raw: { final_response: "Done." } }]).content).toBe("Done.");
  });

  it("run.cancelled marks stopped; unknown events are ignored", () => {
    expect(run([{ type: "something.else", raw: {} }, { type: "run.cancelled", raw: {} }]).status).toBe("stopped");
  });

  it("real Hermes sequence: internal _thinking ignored, assistant.completed is authoritative", () => {
    const m = run([
      { type: "run.started", raw: {} }, { type: "message.started", raw: {} },
      { type: "tool.started", name: "terminal", raw: {} }, { type: "tool.completed", name: "terminal", raw: {} },
      { type: "assistant.delta", delta: "The command printed", raw: {} },
      { type: "tool.started", name: "_thinking", raw: {} }, { type: "tool.progress", raw: { tool_name: "_thinking" } },
      { type: "assistant.completed", raw: { content: "The command printed hermes-e2e." } },
      { type: "run.completed", raw: {} }, { type: "done", raw: {} },
    ]);
    expect(m.content).toBe("The command printed hermes-e2e.");
    expect(m.tools.map((t) => t.name)).toEqual(["terminal"]);
    expect(m.status).toBe("done");
  });

  it("settle leaves finished steps alone", () => {
    const t = [{ id: "1", name: "a", status: "done" as const, args: null, preview: null, startedAt: 1, endedAt: 2, textOffset: 0 }];
    expect(settle(t, "failed")).toBe(t);
  });

  it("keeps tool args, preview and text offset, and attaches results from run.completed", () => {
    const m = run([
      { type: "assistant.delta", delta: "Looking now.\n\n", raw: {} },
      { type: "tool.started", name: "node_run", raw: { tool_name: "node_run", preview: "ls", args: { command: "ls" } } },
      { type: "tool.completed", name: "node_run", raw: {} },
      { type: "assistant.delta", delta: "Done.", raw: {} },
      { type: "run.completed", raw: { messages: [
        { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "node_run", arguments: "{\"command\":\"ls\"}" } }] },
        { role: "tool", tool_call_id: "c1", content: "{\"ok\":true,\"result\":{\"stdout\":\"a.txt\"}}" },
      ] } },
    ]);
    expect(m.tools[0]).toMatchObject({ name: "node_run", preview: "ls", args: { command: "ls" }, textOffset: 14, status: "done" });
    expect((m.tools[0]!.result!.json as { result: { stdout: string } }).result.stdout).toBe("a.txt");
    expect(turnParts(m).map((p) => p.kind)).toEqual(["text", "tools", "text"]);
  });

  it("folds stored assistant/tool messages into one turn with results", () => {
    const ms = fromHistory([
      { role: "user", content: "hi" },
      { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "web_search", arguments: "{\"query\":\"x\"}" } }] },
      { role: "tool", tool_call_id: "a", content: "{\"data\":{\"web\":[{\"title\":\"T\",\"url\":\"https://t.dev\"}]}}" },
      { role: "assistant", content: "Answer" },
    ]);
    expect(ms).toHaveLength(2);
    expect(ms[1]).toMatchObject({ content: "Answer", tools: [{ name: "web_search", args: { query: "x" } }] });
    expect(ms[1]!.tools[0]!.result?.json).toBeTruthy();
  });
});

describe("history", () => {
  it("normalizes content shapes", () => {
    expect(contentText("hi")).toBe("hi");
    expect(contentText([{ type: "text", text: "a" }, "b"])).toBe("ab");
    expect(contentText({ text: "c" })).toBe("c");
    expect(contentText(null)).toBe("");
  });
  it("folds tool calls and drops tool messages", () => {
    const out = fromHistory([
      { id: 1, role: "user", content: "q" },
      { id: 2, role: "assistant", content: "", tool_calls: [{ function: { name: "web_search" } }] },
      { id: 3, role: "tool", content: "result" },
      { id: 4, role: "assistant", content: "answer" },
    ]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(out[1]).toMatchObject({ content: "answer", tools: [{ name: "web_search", status: "done" }] });
  });
  it("labels tools", () => {
    expect(toolLabel("web_search")).toBe("Searching the web");
    expect(toolLabel("custom_tool.run")).toBe("Custom tool run");
  });
});

describe("format", () => {
  const now = Date.parse("2026-10-15T12:00:00Z");
  it("relative time", () => {
    expect(relativeTime(null, now)).toBe("never");
    expect(relativeTime("2026-10-15T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-10-15T11:30:00Z", now)).toBe("30 min ago");
    expect(relativeTime(now / 1000 - 7200, now)).toBe("2 h ago");
    expect(relativeTime("2026-10-15T12:10:00Z", now)).toBe("in 10 min");
    expect(relativeTime("garbage", now)).toBe("unknown");
  });
  it("money", () => {
    expect(money(289.4, "USD")).toMatch(/289\.40/);
    expect(money(5, "NOPE")).toBe("5.00 NOPE");
  });
  it("connection labels", () => {
    expect(connectionLabel("connected", "a@b.c")).toBe("Connected as a@b.c");
    expect(connectionLabel("connected")).toBe("Connected");
    expect(connectionLabel("needs_attention")).toBe("Needs attention");
    expect(connectionLabel("not_connected")).toBe("Not connected");
  });
  it("keep awake", () => {
    expect(keepAwakeUntil("off", now)).toBeNull();
    expect(keepAwakeUntil("8h", now)).toBe("2026-10-15T20:00:00.000Z");
  });
  it("service names", () => {
    expect(serviceName("telegram")).toBe("Telegram");
    expect(serviceName("Uber")).toBe("Uber");
  });
  it("session titles", () => {
    expect(sessionTitle({ title: " Trip " })).toBe("Trip");
    expect(sessionTitle({ title: null, preview: "hello" })).toBe("hello");
    expect(sessionTitle({})).toBe("New chat");
  });
});

describe("web helpers", () => {
  it("device names", () => {
    expect(webDeviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140 Safari/537.36")).toBe("Chrome on macOS");
    expect(webDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1")).toBe("Safari on iOS");
  });
  it("browser labels", () => {
    expect(browserDeviceLabel("chrome")).toBe("Chrome extension");
    expect(browserDeviceLabel("edge")).toBe("Edge extension");
    expect(browserDeviceLabel(null)).toBe("Chrome extension");
    expect(browserDeviceLabel("safari")).toBe("Safari");
    expect(browserName("vivaldi")).toBe("Vivaldi");
    expect(serviceName("chrome")).toBe("Chrome");
  });
  it("safeNext keeps the query (connect page round trip)", () => {
    expect(safeNext("/app/connect/browser?code=ABCD-2345&name=Chrome")).toBe("/app/connect/browser?code=ABCD-2345&name=Chrome");
  });
  it("safeNext blocks open redirects", () => {
    expect(safeNext("/app/settings")).toBe("/app/settings");
    expect(safeNext("//evil.com")).toBe("/app");
    expect(safeNext("https://evil.com")).toBe("/app");
    expect(safeNext(null)).toBe("/app");
    // TST-AUTH-001: browsers strip tabs/newlines, so these resolve to //evil.com
    for (const bad of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/\\evil.com", "/app\\..\\evil.com", "/\u0000/evil.com", "///evil.com"]) expect(safeNext(bad), JSON.stringify(bad)).toBe("/app");
  });
  it("localStore degrades without localStorage", async () => {
    const s = localStore();
    expect(await s.get("x")).toBeNull();
    await s.set("x", "1");
  });

  it("merges results from the stored transcript of the running turn", () => {
    const m = run([{ type: "tool.started", name: "browser_navigate", raw: { args: { url: "https://x.dev" } } }]);
    const hist = [
      { role: "user", content: "old" }, { role: "assistant", content: "", tool_calls: [{ id: "z", function: { name: "browser_navigate", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "z", content: "{\"screenshot\":\"https://old\"}" },
      { role: "user", content: "go" },
    ];
    expect(mergeTranscript(m, hist)).toBe(m);
    const live = [...hist,
      { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "browser_navigate", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: "{\"title\":\"X\",\"screenshot\":\"data:image/png;base64,AAAA\"}" }];
    const next = mergeTranscript(m, live);
    expect(next.tools[0]!.result?.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(mergeTranscript(next, live)).toBe(next);
  });

  it("history keeps text said before a tool call above it; live merges wait for this turn's user message", () => {
    const ms = fromHistory([
      { role: "user", content: "go" },
      { role: "assistant", content: "Opening it.", tool_calls: [{ id: "a", function: { name: "web_search", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: "{}" },
    ]);
    expect(turnParts(ms[1]!).map((p) => p.kind)).toEqual(["text", "tools"]);
    const m = run([{ type: "tool.started", name: "web_search", raw: {} }]);
    const prev = [{ role: "user", content: "old question" }, { role: "assistant", content: "", tool_calls: [{ id: "z", function: { name: "web_search", arguments: "{}" } }] }, { role: "tool", tool_call_id: "z", content: "{\"old\":1}" }];
    expect(mergeTranscript(m, prev, "new question")).toBe(m);
  });
});

describe("thinking blocks", () => {
  const msgs = [
    { role: "user", content: "add" },
    { role: "assistant", content: "Opening it.", reasoning: "Need Calculator first.", tool_calls: [{ id: "a", function: { name: "computer_use", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "a", content: "{}" },
    { role: "assistant", content: "", reasoning_content: "Now the digits.", tool_calls: [{ id: "b", function: { name: "computer_use", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "b", content: "{}" },
    { role: "assistant", content: "Done: 1081.", reasoning: null },
  ] as never;

  it("joins all stored thinking of a turn into one panel text, dropping empty ones", () => {
    const [, turn] = fromHistory(msgs);
    expect(turn!.thinking).toBe("Need Calculator first.\n\nNow the digits.");
    expect(turnParts(turn!).map((p) => p.kind)).toEqual(["text", "tools", "text"]);
  });

  it("streams live: deltas append, the block is live while thinking and closes at the first text or tool", () => {
    const ev = (type: string, raw: unknown = {}) => ({ type, raw }) as never;
    const think = (delta: string) => ev("tool.progress", { tool_name: "_reasoning", delta });
    let m: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
    m = applyChatEvent(m, think("Need to "));
    m = applyChatEvent(m, think("open it."));
    expect([m.thinking, m.thinkingLive]).toEqual(["Need to open it.", true]);
    m = applyChatEvent(m, ev("tool.progress", { tool_name: "_thinking", delta: "preview" }));
    expect([m.thinking, m.thinkingLive]).toEqual(["Need to open it.", true]);
    m = applyChatEvent(m, { type: "tool.started", name: "terminal", raw: {} } as never);
    expect(m.thinkingLive).toBe(false);
    m = applyChatEvent(m, think("Now check."));
    expect([m.thinking, m.thinkingLive]).toEqual(["Need to open it.\n\nNow check.", true]);
    m = applyChatEvent(m, { type: "assistant.delta", delta: "Done", raw: {} } as never);
    expect(m.thinkingLive).toBe(false);
  });

  it("stored reasoning is not added on top of what streamed live", () => {
    let m: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
    m = applyChatEvent(m, { type: "tool.progress", raw: { tool_name: "_reasoning", delta: "Live." } } as never);
    m = applyChatEvent(m, { type: "run.completed", raw: { final_response: "ok", messages: [{ role: "user", content: "x" }, { role: "assistant", content: "ok", reasoning: "Stored." }] } } as never);
    expect(m.thinking).toBe("Live.");
  });

  it("a turn without reasoning is unchanged", () => {
    const [, turn] = fromHistory([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }] as never);
    expect(turn!.thinking).toBeUndefined();
    expect(turnParts(turn!).map((p) => p.kind)).toEqual(["text"]);
  });
});

describe("instance notices and empty turns (QA 2026-10-29)", () => {
  const SHUTDOWN = "Gateway shutting down: this turn was interrupted and will not be run again. Send your message again once Hermes is back.";
  it("a restart boundary closes the turn as a notice, without its copy", () => {
    const ms = fromHistory([
      { id: 1, role: "user", content: "rm -rf ~/qa-resume && echo ok" },
      { id: 2, role: "assistant", content: "Removing it.", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: "{}" } }] },
      { id: 3, role: "tool", tool_call_id: "c1", content: "BLOCKED: Command approval was withdrawn" },
      { id: 4, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
    ] as never);
    expect(ms).toHaveLength(2);
    expect(ms[1]).toMatchObject({ role: "assistant", status: "error", notice: "interrupted", content: "Removing it." });
    expect(ms[1]!.content).not.toContain("Gateway");
  });
  it("a resume prompt marks the cut-off turn resumed and its answer follows", () => {
    const ms = fromHistory([
      { id: 1, role: "user", content: "do it" },
      { id: 2, role: "assistant", content: SHUTDOWN },
      { id: 3, role: "user", content: "[VIXI RESUME] Vixi restarted while you were working on the user's last request" },
      { id: 4, role: "assistant", content: "Done now." },
    ] as never);
    expect(ms.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(ms[1]).toMatchObject({ resumed: true, status: "done", notice: "interrupted" });
    expect(ms[2]).toMatchObject({ content: "Done now.", status: "done" });
  });
  it("an empty reply with nothing else is an error turn, live and from history", () => {
    const live = run([{ type: "assistant.completed", raw: { content: "(empty)" } } as ChatEvent, { type: "run.completed", raw: {} }]);
    expect(live).toMatchObject({ status: "error", content: "" });
    expect(live.error).toBeUndefined();
    const ms = fromHistory([{ id: 1, role: "user", content: "hi" }, { id: 2, role: "assistant", content: "(empty)" }] as never);
    expect(ms[1]).toMatchObject({ status: "error", content: "" });
    // Only steps (a shared file) is a finished turn.
    const steps = run([{ type: "tool.started", name: "share_file", raw: { tool_name: "share_file" } } as ChatEvent, { type: "run.completed", raw: {} }]);
    expect(steps.status).toBe("done");
  });
  it("assistant.completed equal to the deltas changes nothing", () => {
    const m = run([{ type: "assistant.delta", delta: "Hello", raw: {} } as ChatEvent, { type: "assistant.completed", raw: { content: "Hello" } } as ChatEvent]);
    expect(m.content).toBe("Hello");
  });
  it("following a resume run drops the stored copy of that run (each step shows once)", () => {
    const RESUME = "[VIXI RESUME] Vixi restarted while you were working on the user's last request";
    const tool = (id: string) => ({ id, function: { name: "terminal", arguments: "{}" } });
    const history = fromHistory([
      { id: 1, role: "user", content: "do it" },
      { id: 2, role: "assistant", content: "", tool_calls: [tool("c1")] },
      { id: 3, role: "tool", tool_call_id: "c1", content: "ok" },
      { id: 4, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
      { id: 5, role: "user", content: RESUME },
      { id: 6, role: "assistant", content: "Retrying.", tool_calls: [tool("c2")] },
    ] as never);
    const live: UiMessage = { id: "live", role: "assistant", content: "", tools: [], status: "streaming" };
    const ms = alignRunStart([...history, live], "live", { user_message: { role: "user", content: RESUME } });
    expect(ms.map((m) => m.id)).toEqual([history[0]!.id, history[1]!.id, "live"]);
    expect(ms[1]).toMatchObject({ resumed: true, status: "done" });
    // History without the resume row yet: the cut-off turn becomes the marker, nothing else goes.
    const early = alignRunStart([...history.slice(0, 2).map((m) => ({ ...m, resumed: undefined, status: m.role === "assistant" ? "error" as const : m.status })), live], "live", { user_message: { content: RESUME } });
    expect(early.map((m) => m.id)).toEqual([history[0]!.id, history[1]!.id, "live"]);
    expect(early[1]).toMatchObject({ resumed: true, status: "done" });
  });
  it("a second restart in the same chat: the older restart's marker and every turn after it stay", () => {
    const RESUME = "[VIXI RESUME] Vixi restarted while you were working on the user's last request";
    const tool = (id: string) => ({ id, function: { name: "terminal", arguments: "{}" } });
    const history = fromHistory([
      { id: 1, role: "user", content: "old task" },
      { id: 2, role: "assistant", content: SHUTDOWN, display_kind: "failed_turn" },
      { id: 3, role: "user", content: RESUME },
      { id: 4, role: "assistant", content: "old done" },
      { id: 5, role: "user", content: "second question" },
      { id: 6, role: "assistant", content: "second answer" },
      { id: 7, role: "user", content: "new task" },
      { id: 8, role: "assistant", content: "", tool_calls: [tool("c1")] },
    ] as never);
    const live: UiMessage = { id: "live", role: "assistant", content: "", tools: [], status: "streaming" };
    // Killed with no boundary row and never marked: the cut-off turn after "new task" is the marker.
    const ms = alignRunStart([...history, live], "live", { user_message: { content: RESUME } });
    expect(ms.map((m) => m.role === "user" ? m.content : m.content || m.id)).toEqual(
      ["old task", history[1]!.id, "old done", "second question", "second answer", "new task", history[6]!.id, "live"]);
    expect(ms[6]).toMatchObject({ resumed: true, status: "done" });
    expect(ms[1]).toMatchObject({ resumed: true });   // the older restart is untouched
    // Nothing after the last user message yet: a new marker goes after it, nothing earlier is dropped.
    const bare = alignRunStart([...history.slice(0, 6), live], "live", { user_message: { content: RESUME } });
    expect(bare.slice(0, 6)).toEqual(history.slice(0, 6));
    expect(bare[6]).toMatchObject({ role: "assistant", resumed: true, notice: "interrupted", status: "done" });
    expect(bare[7]!.id).toBe("live");
  });
  it("a run a restart cut off reads as the restart notice live too, a Stop stays Stopped", () => {
    expect(run([{ type: "run.cancelled", raw: { interrupted: true, restarted: true } }])).toMatchObject({ status: "error", notice: "interrupted" });
    expect(run([{ type: "run.cancelled", raw: { interrupted: true } }]).status).toBe("stopped");
  });
  it("an interrupted provider call's stand-in text is never the reply (live = reload)", () => {
    const stand = "Operation interrupted: waiting for model response (3.2s elapsed).";
    const t = run([
      { type: "assistant.completed", raw: { content: stand, interrupted: true, restarted: true } } as ChatEvent,
      { type: "run.cancelled", raw: { interrupted: true, restarted: true } } as ChatEvent,
    ]);
    expect(t).toMatchObject({ content: "", status: "error", notice: "interrupted" });
    // A Stop in the same window: no text either, and Stopped.
    expect(run([{ type: "assistant.completed", raw: { content: stand, interrupted: true } } as ChatEvent, { type: "run.cancelled", raw: { interrupted: true } } as ChatEvent]))
      .toMatchObject({ content: "", status: "stopped" });
    // What streamed before stays.
    expect(run([{ type: "assistant.delta", delta: "Working on" } as ChatEvent, { type: "assistant.completed", raw: { content: stand, interrupted: true } } as ChatEvent]).content).toBe("Working on");
    // The same text on run.completed's final_response (nothing streamed) is dropped too.
    expect(run([{ type: "run.completed", raw: { final_response: stand, interrupted: true } } as ChatEvent]).content).toBe("");
  });
  it("the pending-tool-result fallback reply is a 'didn't finish' notice with Retry, live and from history", () => {
    const NO_REPLY = "No reply: the turn stopped while a tool result was still pending. Send `continue` to let the model summarize.";
    const live = run([{ type: "assistant.completed", raw: { content: NO_REPLY } } as ChatEvent, { type: "run.completed", raw: {} } as ChatEvent]);
    expect(live).toMatchObject({ content: "", status: "error", notice: "partial" });
    const stored = fromHistory([{ id: 1, role: "user", content: "go" }, { id: 2, role: "assistant", content: NO_REPLY }] as never);
    expect(stored[1]).toMatchObject({ content: "", status: "error", notice: "partial" });
  });
  it("the person's own sign-out, quit or update ends the turn as a resumable stop that says why, never a crash", () => {
    const signedOut = run([{ type: "tool.started", name: "terminal", raw: {} } as ChatEvent, { type: "run.failed", raw: { code: "signed_out", error: "server words", resumable: true } } as ChatEvent]);
    expect(signedOut).toMatchObject({ status: "error", notice: "interrupted", stopCause: "signed_out" });
    expect(signedOut.error).toBe("Vixi stopped because you signed out. Nothing was lost. Press Continue to pick up where it left off.");
    expect(signedOut.error).not.toMatch(/try again|restarted while working/i);
    expect(signedOut.tools[0]!.status).toBe("failed");
    expect(run([{ type: "run.failed", raw: { code: "app_restarted" } } as ChatEvent]).error).toBe("Vixi AI was updated and restarted while working. Press Continue to pick up where it left off.");
    expect(run([{ type: "run.failed", raw: { code: "app_quit" } } as ChatEvent])).toMatchObject({ stopCause: "app_quit", notice: "interrupted" });
    // a crash: resumable too (Continue), but not blamed on the person
    const crash = run([{ type: "run.failed", raw: { code: "instance_restarted" } } as ChatEvent]);
    expect(crash).toMatchObject({ status: "error", notice: "interrupted" });
    expect(crash.stopCause).toBeUndefined();
    expect(crash.error).not.toMatch(/try again/i);
    // an older instance says nothing about resuming: a plain failure keeps its Retry
    expect(run([{ type: "run.failed", raw: { code: "agent_error", error: "boom" } } as ChatEvent]).notice).toBeUndefined();
    expect(run([{ type: "run.failed", raw: { code: "node_offline" } } as ChatEvent]).notice).toBeUndefined();
  });
  it("a clean drain for a sign-out names it on the restart cancel; a Stop stays a Stop", () => {
    const cut = run([{ type: "run.cancelled", raw: { restarted: true, stop_reason: "signed_out" } } as ChatEvent]);
    expect(cut).toMatchObject({ status: "error", notice: "interrupted", stopCause: "signed_out" });
    expect(cut.error).toMatch(/signed out/);
    expect(run([{ type: "run.cancelled", raw: { restarted: true } } as ChatEvent]).stopCause).toBeUndefined();
    expect(run([{ type: "run.cancelled", raw: { interrupted: true } } as ChatEvent]).status).toBe("stopped");
  });
  it("an approval card of a turn the sign-out stopped expires, it is never left actionable beside the notice", () => {
    const m = run([toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r1", request_id: "q1", command: "buy it", description: "x" }) }),
      { type: "run.failed", raw: { code: "signed_out" } } as ChatEvent]);
    expect(m.approvals?.length).toBe(1);
    expect(m.approvals?.every((a) => a.state === "expired")).toBe(true);
  });
  it("the session state's reason rides onto the notice a reload shows", () => {
    const ms = fromHistory([{ id: 1, role: "user", content: "do it" }] as never);
    expect(markInterrupted(ms, "signed_out")[1]).toMatchObject({ notice: "interrupted", stopCause: "signed_out" });
    expect(markInterrupted(ms, "killed")[1]!.stopCause).toBeUndefined();
  });
  it("a killed turn (no boundary row) gets the notice from the session state", () => {
    const ms = fromHistory([{ id: 1, role: "user", content: "do it" }, { id: 2, role: "assistant", content: "", tool_calls: [{ id: "c", function: { name: "terminal", arguments: "{}" } }] }] as never);
    expect(markInterrupted(ms)[1]).toMatchObject({ status: "error", notice: "interrupted" });
    const onlyUser = markInterrupted(fromHistory([{ id: 1, role: "user", content: "do it" }] as never));
    expect(onlyUser[1]).toMatchObject({ role: "assistant", status: "error", notice: "interrupted" });
    const withNotice = ms.map((m) => ({ ...m, notice: "interrupted" as const }));
    expect(markInterrupted(withNotice)).toBe(withNotice);   // already has its notice: unchanged
  });
});
