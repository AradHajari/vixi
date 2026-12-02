// Send now ends the turn (owner incident 2026-11-22; QA-019's background turn is retired): nothing the turn planned runs
// after it, nothing goes on as a background turn, and the chat reads the same live and after a reload on every client.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyChatEvent, fromHistory, stopTurn, type UiMessage } from "./chat";
import { steerAnswered, markSendNow, nextQueued, pendingSteerOf, steerItem, steersAfterTurn, type ChatEvent, type SessionMessage } from "@hermes/client";

const e = (type: string, raw: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type, raw, ...extra }) as unknown as ChatEvent;
const tc = (id: string, name: string) => ({ id, type: "function", function: { name, arguments: "{}" } });
const live = (): UiMessage => ({ id: "a1", role: "assistant", content: "", tools: [], status: "streaming" });

describe("live: Send now ends the bubble", () => {
  it("stopTurn(forSend): the steps stay marked stopped, the turn reads done (not Stopped)", () => {
    let m = live();
    m = applyChatEvent(m, e("tool.started", { run_id: "run_1", tool_name: "terminal", tool_call_id: "c1" }, { name: "terminal" }));
    const s = stopTurn(m, undefined, true);
    expect(s.status).toBe("done");
    expect(s.tools[0]!.status).not.toBe("running");
    expect(stopTurn(m).status).toBe("stopped");
  });

  it("run.cancelled: the turn stops in place, the step it was on is not shown as still running, no background marker", () => {
    let m = live();
    m = applyChatEvent(m, e("tool.started", { run_id: "run_1", tool_name: "user_browser_click", tool_call_id: "c1" }, { name: "user_browser_click" }));
    m = applyChatEvent(m, e("assistant.delta", { run_id: "run_1" }, { delta: "Clicking the pay button" }));
    m = applyChatEvent(m, e("run.cancelled", { run_id: "run_1" }));
    expect(m.status).toBe("stopped");
    expect(m.content).toBe("Clicking the pay button");              // the partial answer stays
    expect(m.tools[0]!.status).not.toBe("running");
    expect("background" in m).toBe(false);
  });

  it("an instance from before the change that still says run.backgrounded: the bubble ends like a stop, nothing is followed", () => {
    let m = live();
    m = applyChatEvent(m, e("tool.started", { run_id: "run_1", tool_name: "terminal", tool_call_id: "c1" }, { name: "terminal" }));
    m = applyChatEvent(m, e("run.backgrounded", { run_id: "run_1", background_turn: "bt_0123456789ab", seq: 12 }));
    expect(m.status).not.toBe("streaming");
    expect(m.endedAt).toBeDefined();
    expect("background" in m).toBe(false);
  });

  it("Send now while the turn is still thinking (run.completed, interrupted, nothing said): not the red Something-went-wrong card", () => {
    const m = applyChatEvent(live(), e("run.completed", { run_id: "r", interrupted: true, final_response: "" }));
    expect(m.status).toBe("done");
    expect(m.error).toBeUndefined();
    // an empty turn that was NOT cut still reads as one that did not finish
    expect(applyChatEvent(live(), e("run.completed", { run_id: "r", final_response: "" })).status).toBe("error");
  });

  it("a turn that already ended ignores a late event of the old kind", () => {
    const done = applyChatEvent({ ...live(), content: "x" }, e("run.completed", { run_id: "r" }));
    expect(done.status).toBe("done");
    expect(applyChatEvent(done, e("run.backgrounded", { run_id: "r", background_turn: "bt_x" })).status).toBe("done");
  });
});

describe("the queue around Send now", () => {
  it("a Send-now item the turn had taken still goes next (live 2026-11-23: the cut turn never answered it); a steer the turn never read comes back to the queue", () => {
    const a = steerItem("s1", "Reply with exactly NOW-1.", "delivered");
    const b = steerItem("s1", "also check the logs", "delivered");
    let list = markSendNow([a, b], a.id);
    const ev = e("run.cancelled", { run_id: "r", pending_steer: "also check the logs" });
    list = steersAfterTurn(list, "s1", pendingSteerOf(ev));
    expect(nextQueued(list, "s1")?.text).toBe("Reply with exactly NOW-1.");
    expect(list.map((x) => x.text)).toContain("also check the logs");
  });

  it("a Send-now item the turn did NOT read goes next, first, as its own turn", () => {
    const a = steerItem("s1", "did you finish the purchase?", "queued");
    const other = steerItem("s1", "later note", "queued");
    const list = steersAfterTurn(markSendNow([other, a], a.id), "s1", null);
    expect(nextQueued(list, "s1")?.text).toBe("did you finish the purchase?");
  });

  it("a tab that did not write the steer (a follower of the run) never queues its pending text", () => {
    const mine = steerItem("s1", "my own note", "queued");
    const ev = e("run.cancelled", { run_id: "r", pending_steer: "SENDNOW from the other device" });
    const list = steersAfterTurn([mine], "s1", pendingSteerOf(ev));
    expect(list.map((x) => x.text)).toEqual(["my own note"]);
    expect(steersAfterTurn([], "s1", "from elsewhere")).toEqual([]);
  });

  it("each item knows when you sent it (the queue shows the time)", () => {
    const before = Date.now();
    const x = steerItem("s1", "hwats going on");
    expect(x.sentAt).toBeGreaterThanOrEqual(before);
    expect(x.sentAt).toBeLessThanOrEqual(Date.now());
  });
});

describe("history: a turn cut by Send now reads as it ran", () => {
  const user = (id: number, content: string): SessionMessage => ({ id, role: "user", content });
  const steer = (id: number, text: string): SessionMessage => ({
    id, role: "user", display_kind: "steer",
    content: `[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position (they wrote it while you were working: answer it FIRST)]\n${text}\n[/OUT-OF-BAND USER MESSAGE]` });

  it("real tool results stay, skipped calls are not shown as running, the steer is the person's own message after them", () => {
    const msgs: SessionMessage[] = [
      user(1, "rent it"),
      { id: 2, role: "assistant", content: "", tool_calls: [tc("c1", "user_browser_navigate"), tc("c2", "user_browser_click")] },
      { id: 3, role: "tool", tool_call_id: "c1", content: "{\"ok\":true}" },
      { id: 4, role: "tool", tool_call_id: "c2", content: "[Tool call not started: the user sent you a message while you were working. It follows these results.]" },
      steer(5, "did you finalize purchase??"),
      { id: 6, role: "assistant", content: "Not yet: nothing was bought." },
    ];
    const ui = fromHistory(msgs, [], { running: false });
    expect(ui.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(ui[2]!.content).toBe("did you finalize purchase??");     // the marker is stripped: only what the person wrote
    expect(ui[1]!.tools.map((t) => t.status)).not.toContain("running");
    expect(ui.every((m) => !("background" in m))).toBe(true);
    expect(ui[3]!.content).toBe("Not yet: nothing was bought.");
  });

  it("a turn Send now cut before it said anything is not a failed turn (no red card), and the steer gets its own answer", () => {
    const ui = fromHistory([
      user(1, "write an essay"),
      { id: 2, role: "assistant", content: "Your request was not processed. Send it again if you still want me to carry it out.", display_kind: "failed_turn" },
      user(3, "just say hello"),   // the steer the turn never read comes back as the next message
      { id: 4, role: "assistant", content: "Hello!" },
    ], [], { running: false });
    expect(ui.filter((m) => m.role === "assistant" && m.status === "error")).toEqual([]);
    expect(ui.at(-1)!.content).toBe("Hello!");
  });

  it("rows an older Send-now background turn left in a chat are ordinary rows: in order, nothing streaming, nothing to follow", () => {
    const stamp = (id: string, status: "done" | "running") => ({ id, run_id: "run_1", status, seq: 7 });
    const ui = fromHistory([
      user(1, "first"),
      { id: 2, role: "assistant", content: "", tool_calls: [tc("c1", "terminal")] },
      { id: 3, role: "tool", tool_call_id: "c1", content: "one" },
      { id: "bt_1:0", role: "assistant", content: "first done", vixi_background_turn: stamp("bt_1", "done") },
      user(4, "second"),
      { id: "bt_2:0", role: "assistant", content: "", vixi_background_turn: stamp("bt_2", "running") },
      user(5, "third"),
      { id: 6, role: "assistant", content: "third done" },
    ], [], { running: false });
    expect(ui.map((m) => (m.role === "user" ? `> ${m.content}` : m.content))).toEqual(["> first", "first done", "> second", "> third", "third done"].filter(Boolean));
    expect(ui.every((m) => m.status !== "streaming" && !("background" in m))).toBe(true);
  });
});

describe("reload after Send now", () => {
  it("the turn cut for the person's own Send-now text reads Stopped, not the red 'Didn't finish' card (rows as stored on staging b2af2d8)", () => {
    const rows = [
      { id: 1, role: "user", content: "Run `sleep 120` in the terminal" },
      { id: 2, role: "assistant", content: "", tool_calls: [tc("c1", "terminal")] },
      { id: 3, role: "tool", tool_call_id: "c1", tool_name: "terminal", content: "{\"output\": \"\", \"exit_code\": null, \"status\": \"yielded_to_background\"}" },
      { id: 4, role: "user", display_kind: "steer", content: "[OUT-OF-BAND USER MESSAGE \u2014 a direct message from the user, delivered once at this position (they wrote it while you were working: when it is the newest message, answer it FIRST, before any further tool call, and stop any action that conflicts with it); not tool output]\nNever mind that, just say hello.\n[/OUT-OF-BAND USER MESSAGE]" },
      { id: 5, role: "assistant", display_kind: "failed_turn", content: "This turn did not complete. Some actions may already have run; verify their effects before resending." },
    ] as unknown as SessionMessage[];
    const ms = fromHistory(rows);
    expect(ms.filter((m) => m.role === "assistant").every((m) => m.status !== "error" && !m.notice)).toBe(true);
    expect(ms.some((m) => m.role === "user" && m.content.includes("Never mind"))).toBe(true);
  });
});

describe("a turn the person moved on from (owner 2026-11-25, session api_1795603617)", () => {
  it("a 'did not complete' boundary followed at once by the person's next message reads Stopped, never the red card", () => {
    const rows = [
      { id: 1, role: "user", content: "start the servers" },
      { id: 2, role: "assistant", content: "", tool_calls: [tc("c1", "terminal")] },
      { id: 3, role: "tool", tool_call_id: "c1", tool_name: "terminal", content: "{\"output\": \"ok\", \"exit_code\": 0}" },
      { id: 4, role: "assistant", display_kind: "failed_turn", content: "This turn did not complete. Some actions may already have run; verify their effects before resending." },
      { id: 5, role: "user", content: "Whats the progress" },
      { id: 6, role: "assistant", content: "Both servers are up." },
    ] as unknown as SessionMessage[];
    const ms = fromHistory(rows);
    const first = ms.find((m) => m.role === "assistant")!;
    expect(first.status).toBe("stopped");
    expect(first.notice).toBeUndefined();
    expect(ms.some((m) => m.status === "error")).toBe(false);
  });
  it("the same boundary with nothing after it is still the honest 'did not finish' card", () => {
    const rows = [
      { id: 1, role: "user", content: "x" },
      { id: 2, role: "assistant", display_kind: "failed_turn", content: "This turn did not complete. Some actions may already have run; verify their effects before resending." },
    ] as unknown as SessionMessage[];
    expect(fromHistory(rows).find((m) => m.role === "assistant")!.status).toBe("error");
  });
});

describe("a steer the turn answered before Send now is not sent again", () => {
  const rows = (answer: string) => [{ role: "user", content: "start" }, { role: "assistant", content: "" }, { role: "user", content: "go on please" }, { role: "assistant", content: answer }];
  it("answered: true; unanswered or interrupt stand-in: false; unknown text: false", () => {
    expect(steerAnswered(rows("Sure, here it is"), "go on please")).toBe(true);
    expect(steerAnswered(rows(""), "go on please")).toBe(false);
    expect(steerAnswered(rows("Operation interrupted: waiting for model response (3.2s elapsed)."), "go on please")).toBe(false);
    expect(steerAnswered(rows("x"), "something else")).toBe(false);
  });
});

describe("two steers typed in quick succession are never lost (owner's Mac run 2026-11-24)", () => {
  it("both queued (the run could not take them): after the turn they go out one per turn, oldest first, each once", () => {
    let l = [steerItem("s", "first steer", "queued"), steerItem("s", "second steer", "queued")];
    l = steersAfterTurn(l, "s", null);
    const order: string[] = [];
    for (let i = 0; i < 3; i++) { const q = nextQueued(l, "s"); if (!q) break; order.push(q.text); l = l.filter((x) => x.id !== q.id); }
    expect(order).toEqual(["first steer", "second steer"]);
  });
  it("one delivered + one still sending when the turn ends: both come back queued (the delivered one marked taken: the queue drops it if the transcript shows an answer), none vanishes", () => {
    const l = steersAfterTurn([steerItem("s", "a", "delivered"), steerItem("s", "b", "sending")], "s", null);
    expect(l.map((x) => [x.text, x.state, x.taken === true])).toEqual([["a", "queued", true], ["b", "queued", false]]);
  });
  it("the terminal event's pending text stands for both items once (not twice)", () => {
    const l = steersAfterTurn([steerItem("s", "first", "delivered"), steerItem("s", "second", "sending")], "s", "second");
    expect(l.filter((x) => x.text.includes("second")).length).toBe(1);
  });
});

describe("Send now is a steer (owner 2026-11-25)", () => {
  const chat = readFileSync(new URL("../components/app/chat.tsx", import.meta.url), "utf8");
  it("the web chat never interrupts a run for Send now, so no timer can hard-stop a newer run", () => {
    expect(chat).not.toContain("interruptRun");
    expect(chat).not.toContain("INTERRUPT_GRACE_MS");
    expect(chat).not.toContain("markSendNow");
  });
  it("Stop is the only caller of stopRemote and takes the run id it was given", () => {
    expect([...chat.matchAll(/stopRemote\(/g)].length).toBeGreaterThan(0);
    expect(chat).toMatch(/function stopRemote\(runId: string, ac: AbortController\)/);
  });
});

describe("a message sent while Vixi works waits in the queue (owner 2026-12-02)", () => {
  const chat = readFileSync(new URL("../components/app/chat.tsx", import.meta.url), "utf8");
  const queue = readFileSync(new URL("../components/app/chat/steer-queue.tsx", import.meta.url), "utf8");
  const composer = readFileSync(new URL("../components/app/chat/composer.tsx", import.meta.url), "utf8");
  it("Enter queues it (nothing goes to the running turn by itself); only Send now or ⌘/Ctrl+Enter steers it in", () => {
    expect(chat).toContain(`steerItem(sid, text, now ? "sending" : "queued")`);
    expect(chat).toContain("if (now) void deliver(");
    expect(chat).toContain("steer(msg, opts.now)");
    expect(composer).toContain("submit(undefined, e.metaKey || e.ctrlKey)");
  });
  it("each queued row has Send now, Edit (in place, the queue waits) and Remove; no separate 'At next step'", () => {
    for (const id of ["steer-send-now", "steer-edit", "steer-remove", "steer-edit-input", "steer-edit-save"]) expect(queue).toContain(id);
    expect(queue).not.toContain("steer-next-step");
    expect(chat).toContain("nextQueued(steers, active, editingSteer)");
  });
  it("the queue is kept per tab across a reload", () => {
    expect(chat).toMatch(/sessionStorage\.setItem\(STEER_KEY, JSON\.stringify\(steersToKeep\(steers\)\)\)/);
    expect(chat).toContain("restoreSteers(JSON.parse(sessionStorage.getItem(STEER_KEY)");
  });
  it("after a reload the kept queue waits until the instance says the turn is over (live slot-4 run: it went out into a 409 and was lost)", () => {
    expect(chat).toContain("if (restoredSteers.current.has(q.id))");
    expect(chat).toMatch(/if \(runId\) \{ void followRef\.current\(sid\); return; \}/);
  });
});
