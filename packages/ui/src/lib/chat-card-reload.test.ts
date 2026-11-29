// A depth-2 helper's approval card in the root chat's turn survives the end of the turn and a reload, also mid-run (e2e team.spec (d)(e), (g), (h), (i)).
import { describe, expect, it } from "vitest";
import { storedApprovals, toChatEvent, type SessionMessage } from "@hermes/client";
import { applyChatEvent, approvalSlots, fromHistory, isFollowedEvent, seedEndedApprovals, seededAsks, storedUserMessages, turnParts, unplaceApprovals, withStoredApprovals, type UiMessage } from "./chat";

const ev = (event: string, data: Record<string, unknown>) => toChatEvent({ event, data: JSON.stringify(data) });
const T = 1795100940;
const DELEGATE = { id: "call_d", type: "function", function: { name: "delegate_task", arguments: JSON.stringify({ tasks: [{ goal: "Get the repo ready for the release" }] }) } };
/** The root chat as the instance stores it once the turn ended (state.db rows of the failing e2e run, trimmed). */
const stored: SessionMessage[] = [
  { id: 4, role: "user", content: "Get the release ready with helpers", timestamp: T + 1.5 },
  { id: 5, role: "assistant", content: "", tool_calls: [DELEGATE], timestamp: T + 6.2 },
  { id: 6, role: "tool", tool_call_id: "call_d", content: JSON.stringify({ status: "dispatched", mode: "background", delegation_id: "deleg_1" }), timestamp: T + 6.8 },
  { id: 15, role: "assistant", content: "Release ready after you allowed it", finish_reason: "stop", timestamp: T + 22.4 },
  // Patch p37: the helper's result, delivered by the turn itself right after its answer, still under its lease.
  { id: 16, role: "user", display_kind: "async_delegation_complete", content: "[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nA background fan-out unit you dispatched earlier — 1 subagent(s) — has finished.", display_metadata: { delegation_id: "deleg_1" }, timestamp: T + 22.5 },
];

describe("the end of a turn: a platform row is no new message (no reload, the cards stay)", () => {
  it("a helper result delivered into the chat is not counted as the person's message", () => {
    expect(stored.filter((m) => m.role === "user").length).toBe(2);   // what the old count saw: a reload, the card gone
    expect(storedUserMessages(stored)).toBe(1);
  });
  it("nor is a compaction's hidden summary row", () => {
    expect(storedUserMessages([...stored, { id: 17, role: "user", display_kind: "hidden", content: "Summary of earlier messages", timestamp: T + 30 }])).toBe(1);
  });
  it("a message sent from another device still is (the transcript is loaded)", () => {
    expect(storedUserMessages([...stored, { id: 18, role: "user", content: "Also tag the release", timestamp: T + 40 }])).toBe(2);
  });
});

describe("a followed turn: a card seeded from /state sits where it was raised, not above the Run card", () => {
  const ask = { run_id: "run_root", request_id: "req_1", command: "rm -rf ./dist", description: "recursive delete",
    swarm: { run_id: "run_s", member_id: "sa-1", goal: "Clear the old build output" } };
  const replay = (m: UiMessage) => [
    ev("tool.started", { tool_name: "delegate_task", tool_call_id: "call_d", args: { tasks: [{ goal: "Get the repo ready" }] } }),
    ev("tool.completed", { tool_name: "delegate_task", tool_call_id: "call_d", result: "{\"status\":\"dispatched\"}" }),
    ev("approval.request", ask),
  ].reduce((x, e) => applyChatEvent(x, e), m);
  const slotOf = (m: UiMessage) => {
    const parts = turnParts(m);
    return { slot: approvalSlots(m.approvals!, parts.map((p) => (p.kind === "text" ? p : { kind: p.kind, ids: p.calls.map((c) => c.id) })), m.tools)[0], parts: parts.length };
  };
  const empty: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };

  it("seeded, then replayed: the card follows the step that asked (as it did live)", () => {
    const seeded = unplaceApprovals(applyChatEvent(empty, ev("approval.request", ask)));
    expect(seeded.approvals![0]!.after).toBeUndefined();
    const m = replay(seeded);
    expect(m.approvals).toHaveLength(1);
    expect(m.approvals![0]!.after).toEqual({ text: 0, tools: 1 });
    expect(slotOf(m)).toEqual({ slot: 0, parts: 1 });   // after the delegate_task group (the Run card), never -1
    expect(slotOf(m)).toEqual(slotOf(replay(empty)));    // the same place a live turn gives it
  });
  it("without unplacing, the seeded card would sit before every step (the regression on a phone)", () => {
    const m = replay(applyChatEvent(empty, ev("approval.request", ask)));
    expect(slotOf(m).slot).toBe(-1);
  });
  it("a seeded card the replay never reaches follows the last steps", () => {
    const seeded = unplaceApprovals(applyChatEvent(empty, ev("approval.request", ask)));
    const m = applyChatEvent(seeded, ev("tool.started", { tool_name: "delegate_task", tool_call_id: "call_d", args: {} }));
    expect(m.approvals![0]!.after).toBeUndefined();
    expect(slotOf(m).slot).toBe(0);
  });
  it("a card raised live keeps its place when the same request comes again", () => {
    const m = replay(empty);
    const again = applyChatEvent(applyChatEvent(m, ev("assistant.delta", { delta: "Later words" })), ev("approval.request", ask));
    expect(again.approvals![0]!.after).toEqual({ text: 0, tools: 1 });
  });
});

describe("a reload puts the answered cards back from the instance's journal (GET sessions/:id/approvals)", () => {
  const helperAsk = { run_id: "run_root", request_id: "req_1", command: "rm -rf ./dist", description: "Helper “Clear the old build output”: recursive delete",
    swarm: { run_id: "run_s", member_id: "sa-1", goal: "Clear the old build output" } };
  // The route's body: the card, when it was asked (journal `at`, seconds), how it ended.
  const body = [
    { card: helperAsk, at: T + 10, answer: { run_id: "run_root", request_id: "req_1", choice: "once", via: "other" }, expired: false },
    { card: { run_id: "run_root", request_id: "req_2", command: "git push" }, at: T + 12, answer: null, expired: true },
    { card: { run_id: "run_root", request_id: "req_3", command: "ls" }, at: T + 13, answer: null, expired: false },
    { card: { run_id: "run_old", request_id: "req_0", command: "echo" }, at: T - 100, answer: { choice: "deny" }, expired: false },
    { card: { run_id: "run_root", command: "no id" }, at: T + 14, answer: null, expired: true },
    "junk",
  ];
  const parts = (m: UiMessage) => turnParts(m).map((p) => (p.kind === "text" ? p : { kind: p.kind, ids: p.calls.map((c) => c.id) }));

  it("parses the journal's cards (no id, junk: left out)", () => {
    const cards = storedApprovals(body);
    expect(cards.map((c) => c.approval.requestId)).toEqual(["req_1", "req_2", "req_3", "req_0"]);
    expect(cards[0]).toMatchObject({ at: (T + 10) * 1000, answer: { choice: "once", via: "other", afterS: null }, expired: false });
    expect(cards[0]!.approval.helper).toMatchObject({ memberId: "sa-1", goal: "Clear the old build output" });
    expect(cards[0]!.approval.description).toBe("recursive delete");
  });
  it("the answered helper card sits in the turn that raised it: after the Run card, before the final words", () => {
    const ms = withStoredApprovals(fromHistory(stored), storedApprovals(body));
    const turn = ms.find((m) => m.role === "assistant")!;
    expect(turn.approvals?.map((a) => [a.requestId, a.state])).toEqual([["req_1", "approved"], ["req_2", "expired"]]);   // open req_3: the Run card's
    const card = turn.approvals![0]!;
    expect(card.helper?.memberId).toBe("sa-1");
    expect(card.after).toEqual({ text: 0, tools: 1 });
    const ps = parts(turn);
    expect(ps.map((p) => p.kind)).toEqual(["tools", "text"]);
    expect(approvalSlots(turn.approvals!, ps, turn.tools)).toEqual([0, 0]);   // under the delegate_task group, above the words
  });
  it("is the card the live turn showed, answered (the reload no longer loses it)", () => {
    let live: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
    for (const e of [
      ev("tool.started", { tool_name: "delegate_task", tool_call_id: "call_d", args: {} }),
      ev("tool.completed", { tool_name: "delegate_task", tool_call_id: "call_d", result: "{}" }),
      ev("approval.request", helperAsk),
      ev("approval.responded", { run_id: "run_root", request_id: "req_1", choice: "once", via: "other" }),
      ev("assistant.delta", { delta: "Release ready after you allowed it" }),
      ev("run.completed", { run_id: "run_root" }),
    ]) live = applyChatEvent(live, e);
    const reloaded = withStoredApprovals(fromHistory(stored), storedApprovals(body.slice(0, 1))).find((m) => m.role === "assistant")!;
    const pick = (a: NonNullable<UiMessage["approvals"]>[number]) => ({ runId: a.runId, requestId: a.requestId, command: a.command, state: a.state, helper: a.helper, after: a.after });
    expect(reloaded.approvals!.map(pick)).toEqual(live.approvals!.map(pick));
  });
  it("leaves alone a card the list already shows, and a card asked before any turn", () => {
    const once = withStoredApprovals(fromHistory(stored), storedApprovals(body));
    const twice = withStoredApprovals(once, storedApprovals(body));
    expect(twice).toBe(once);
    const base = fromHistory(stored);
    expect(withStoredApprovals(base, [])).toBe(base);
    expect(withStoredApprovals(base, storedApprovals(body.slice(3, 4)))).toBe(base);   // req_0: asked before this chat's first turn
  });
});

describe("a reload mid-run (the root turn still running): the answered helper card is back in the followed turn", () => {
  const helperAsk = { run_id: "run_root", request_id: "req_1", command: "rm -rf ./dist", description: "Helper “Tidy scratch folders”: recursive delete",
    swarm: { run_id: "run_s", member_id: "sa-2", goal: "Tidy scratch folders" } };
  const answer = { run_id: "run_root", request_id: "req_1", choice: "once", via: "other" };
  const cards = storedApprovals([
    { card: helperAsk, at: T + 10, answer, expired: false },
    { card: { run_id: "run_root", request_id: "req_3", command: "ls" }, at: T + 13, answer: null, expired: false },   // open: /state's
    { card: { run_id: "run_old", request_id: "req_0", command: "echo" }, at: T - 100, answer: { choice: "deny" }, expired: false },   // another run
  ]);
  // The run's journal as the stream replays it to a screen that follows it from /state (lastSeq 9).
  const replay = [
    { ...ev("tool.started", { run_id: "run_root", tool_name: "delegate_task", tool_call_id: "call_d", args: {} }), seq: 5 },
    { ...ev("tool.completed", { run_id: "run_root", tool_name: "delegate_task", tool_call_id: "call_d", result: "{}" }), seq: 6 },
    { ...ev("approval.request", helperAsk), seq: 7 },
    { ...ev("approval.responded", answer), seq: 8 },
  ];
  const follow = (m: UiMessage, seeded?: ReadonlySet<string>) => replay.filter((e) => isFollowedEvent(e, "run_root", 9, seeded)).reduce((x, e) => applyChatEvent(x, e), m);
  const empty: UiMessage = { id: "a", role: "assistant", content: "", tools: [], status: "streaming" };
  const pick = (a: NonNullable<UiMessage["approvals"]>[number]) => ({ runId: a.runId, requestId: a.requestId, command: a.command, state: a.state, helper: a.helper, after: a.after });

  it("before: the followed turn lost it (the replay does not raise an ask again, /state has only open ones)", () => {
    expect(follow(empty).approvals ?? []).toEqual([]);
  });
  it("seeded from the journal and placed by the replay where it was raised, reading how it ended: the card the live turn showed", () => {
    const seeded = seededAsks("run_root", [], cards);
    expect([...seeded]).toEqual(["req_1"]);
    const m = follow(unplaceApprovals(seedEndedApprovals(empty, "run_root", cards)), seeded);
    const live = replay.map(({ seq: _seq, ...e }) => e).reduce((x, e) => applyChatEvent(x, e), empty);
    expect(m.approvals!.map(pick)).toEqual(live.approvals!.map(pick));
    expect(m.approvals!.map((a) => [a.requestId, a.state, a.after])).toEqual([["req_1", "approved", { text: 0, tools: 1 }]]);
  });
  it("an open card stays /state's; a card the turn holds is left as it is; another run's is not this turn's", () => {
    const pending = [{ run_id: "run_root", request_id: "req_3", command: "ls" }];
    const open = applyChatEvent(empty, ev("approval.request", pending[0]!));
    const s = seedEndedApprovals(open, "run_root", cards);
    expect(s.approvals!.map((a) => [a.requestId, a.state])).toEqual([["req_3", "pending"], ["req_1", "approved"]]);
    expect(seedEndedApprovals(s, "run_root", cards)).toBe(s);
    expect(seedEndedApprovals(empty, "run_other", cards)).toBe(empty);
    expect([...seededAsks("run_root", pending, cards)].sort()).toEqual(["req_1", "req_3"]);
  });
  it("the replay still does not raise an ask the turn was not seeded with; a new ask after /state comes through", () => {
    const ask = replay[2]!;
    expect(isFollowedEvent(ask, "run_root", 9)).toBe(false);
    expect(isFollowedEvent(ask, "run_root", 9, new Set(["req_9"]))).toBe(false);
    expect(isFollowedEvent(ask, "run_root", 9, new Set(["req_1"]))).toBe(true);
    expect(isFollowedEvent(ask, "run_root", 6)).toBe(true);
    expect(isFollowedEvent({ ...ask, raw: { ...helperAsk, run_id: "run_old" } }, "run_root", 9, new Set(["req_1"]))).toBe(false);
  });
});
