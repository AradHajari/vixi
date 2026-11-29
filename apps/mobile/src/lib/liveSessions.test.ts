import type { ChatEvent, Session } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { alignRunStart, applyEvent, assistantTurn, keepOutcome, messagesToTurns, seedFollowedRun, type Turn } from "./turns";
import { applyActivity, applyPresenceToComputers, applyPresenceToSessions, eventRunId, isActivity, isRunning, originLabel, originOf, pendingApprovalEvent, runActiveId, usedNodeOf } from "./liveSessions";

const mac = { kind: "node" as const, deviceId: "d1", name: "MacBook Pro", os: "macos" as const, online: true };
const mk = (id: string, extra: Record<string, unknown> = {}): Session => ({ id, title: id, last_active: 1, ...extra } as Session);

describe("live sessions", () => {
  it("reads origin and run state from list rows", () => {
    const s = mk("a", { origin: mac, run_state: "waiting_for_approval", run_id: "run_1" });
    expect(originOf(s)?.name).toBe("MacBook Pro");
    expect(isRunning(s)).toBe(true);
    expect(isRunning(mk("b", { run_state: "completed" }))).toBe(false);
    expect(originLabel({ ...mac, online: false })).toBe("MacBook Pro (offline)");
    expect(originOf(mk("c"))).toBeNull();
  });

  it("applies session.activity frames live", () => {
    const list = [mk("a", { origin: mac }), mk("b")];
    const body = { sessionId: "a", runId: "run_9", runState: "running", lastSeq: 4, title: "Trip", origin: { ...mac, online: undefined } };
    expect(isActivity(body)).toBe(true);
    const r = applyActivity(list, body, 5000);
    expect(r.unknown).toBe(false);
    expect(r.sessions[0]).toMatchObject({ run_state: "running", run_id: "run_9", title: "Trip", last_active: 5 });
    expect(originOf(r.sessions[0])?.online).toBe(true); // keeps the known online flag
    expect(list[0]!.run_state).toBeUndefined();
    const done = applyActivity(r.sessions, { sessionId: "a", runId: null, runState: "idle" });
    expect(done.ended).toBe(true);
    const unk = applyActivity(list, { sessionId: "zzz", runId: null, runState: "running" });
    expect(unk.unknown).toBe(true);
    expect(unk.sessions[0]!.id).toBe("zzz"); // added on top; the caller refetches for its preview
  });

  it("keeps the frame's devices and lastActive (shared client reducer)", () => {
    const list = [mk("a", { last_active: 1_700_000_000 })];
    const devices = [{ id: "d1", name: "MacBook Pro", os: "macos", online: true, state: "connected" as const, isDefault: true, lastUsedAt: null }];
    const r = applyActivity(list, { sessionId: "a", runId: null, runState: "idle", devices, lastActive: 1_700_000_050_000 });
    expect(r.sessions[0]!.devices).toEqual(devices);
    expect(r.sessions[0]!.last_active).toBe(1_700_000_050);
    expect(applyActivity(r.sessions, { sessionId: "a", runId: null, runState: "idle", lastActive: 1_700_000_020_000 }).sessions[0]!.last_active).toBe(1_700_000_050); // never backwards
  });

  it("applies device.presence to origins, device chips and computers", () => {
    const devices = [{ id: "d1", name: "MacBook Pro", os: "macos", online: true, state: "connected" as const, isDefault: true, lastUsedAt: null }];
    const list = [mk("a", { origin: mac, devices }), mk("b")];
    const off = applyPresenceToSessions(list, { deviceId: "d1", online: false });
    expect(originOf(off[0])?.online).toBe(false);
    expect(off[0]!.devices![0]!.online).toBe(false);
    expect(off[1]).toBe(list[1]);
    expect(applyPresenceToSessions(off, { deviceId: "d1", online: false })).toBe(off);
    const comps = [{ id: "d1", name: "Mac", os: "macos", online: false, last_seen: null, caps: [] }];
    expect(applyPresenceToComputers(comps, { deviceId: "d1", online: true })![0]!.online).toBe(true);
    expect(applyPresenceToComputers(comps, { deviceId: "zz", online: true })).toBe(comps);
    expect(applyPresenceToComputers(null, { deviceId: "d1", online: true })).toBeNull();
  });

  it("finds the run id in a 409 run_active and on events", () => {
    expect(runActiveId({ code: "run_active", runId: "run_1" })).toBe("run_1");
    expect(runActiveId({ code: "run_active", body: { error: { code: "run_active", run_id: "run_2" } } })).toBe("run_2");
    expect(runActiveId({ code: "run_active" })).toBeNull();
    expect(runActiveId({ code: "duplicate_message" })).toBeUndefined();
    expect(eventRunId({ run_id: "run_3", delta: "x" })).toBe("run_3");
  });

  it("turns pending approvals (raw or parsed) into approval events", () => {
    const raw = pendingApprovalEvent({ run_id: "run_1", request_id: "q1", command: "rm -rf x", description: "Delete", choices: ["once", "deny"] });
    expect((raw as { approval: { runId: string; requestId: string } }).approval).toMatchObject({ runId: "run_1", requestId: "q1" });
    const parsed = pendingApprovalEvent({ runId: "run_1", requestId: "q2", command: "c", description: "d", choices: ["once"] });
    expect((parsed as { approval: { requestId: string } }).approval.requestId).toBe("q2");
  });
});

describe("following a run started elsewhere", () => {
  const tc = (id: string) => ({ id, type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: "rm -rf /tmp/x" }) } });
  const hist = () => messagesToTurns([
    { id: 1, role: "user", content: "run rm" },
    { id: 2, role: "assistant", content: "", tool_calls: [tc("c1")] },
  ] as never, [], { running: true });   // the run is still going: its unanswered call is not a stop

  it("shows the in-progress tool call once, live (no finished copy from history)", () => {
    const live = assistantTurn();
    let turns: Turn[] = [...hist(), live];
    expect(turns[1]!.steps[0]!.status).toBe("done"); // what history alone says
    const started = { type: "run.started", raw: { run_id: "run_1", user_message: { role: "user", content: "run rm" } } } as unknown as ChatEvent;
    turns = alignRunStart(turns, live.id, started.raw);
    const ev = { type: "tool.started", name: "terminal", raw: { run_id: "run_1", tool_name: "terminal", tool_call_id: "c1" } } as unknown as ChatEvent;
    turns = turns.map((t) => (t.id === live.id ? applyEvent(applyEvent(t, started), ev) : t));
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(turns.flatMap((t) => t.steps).map((s) => [s.callId, s.status])).toEqual([["c1", "running"]]);
    expect(turns[1]!.status).toBe("streaming");
  });

  it("keeps Stopped after the transcript replaces the live view", () => {
    const fin = applyEvent(assistantTurn(), { type: "run.cancelled", raw: { run_id: "run_1" } } as unknown as ChatEvent);
    expect(fin.status).toBe("stopped");
    const after = keepOutcome(hist(), fin);
    expect(after[1]!.status).toBe("stopped");
    expect(keepOutcome(hist().slice(0, 1), fin).map((t) => t.status)).toEqual(["done", "stopped"]);
    expect(keepOutcome(hist(), { ...fin, status: "done" })[1]!.status).toBe("done");
  });
});

describe("seeding a followed run from /state", () => {
  const RUN_TS = 1_700_000_100;   // run.started ts (epoch seconds)
  const live = { ...assistantTurn(), id: "live" };
  const hist = () => messagesToTurns([
    { id: 1, role: "user", content: "count to 40 slowly", timestamp: RUN_TS - 600 },
    { id: 2, role: "assistant", content: "1 2 3 … 40", timestamp: RUN_TS - 590 },
  ] as never);
  const show = (ts: Turn[]) => ts.map((t) => (t.id === "live" ? "live" : `${t.role}:${t.text}`));

  it("puts the user bubble before the live turn at once, and the replayed run.started changes nothing", () => {
    const um = { role: "user" as const, content: "QA from another device", timestamp: RUN_TS };
    const seeded = seedFollowedRun(hist(), live, { userMessage: um });
    expect(show(seeded)).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "user:QA from another device", "live"]);
    expect(alignRunStart(seeded, "live", { run_id: "run_1", ts: RUN_TS, user_message: um })).toEqual(seeded);
  });

  it("keeps the earlier answer when the new message is contained in an older one", () => {
    const um = { role: "user" as const, content: "count to 40", timestamp: RUN_TS };
    expect(show(seedFollowedRun(hist(), live, { userMessage: um }))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "user:count to 40", "live"]);
    const stored = messagesToTurns([
      { id: 1, role: "user", content: "count to 40 slowly", timestamp: RUN_TS - 600 }, { id: 2, role: "assistant", content: "1 2 3 … 40", timestamp: RUN_TS - 590 },
      { id: 3, role: "user", content: "count to 40\n\n[note: injected]", timestamp: RUN_TS + 0.2 },
      { id: 4, role: "assistant", content: "1 2", timestamp: RUN_TS + 1 },
    ] as never);
    expect(show(seedFollowedRun(stored, live, { userMessage: um }))).toEqual([
      "user:count to 40 slowly", "assistant:1 2 3 … 40", "user:count to 40\n\n[note: injected]", "live",
    ]);
  });

  it("never turns an internal prompt into a bubble", () => {
    const um = { role: "user" as const, content: "[IMPORTANT: You are running as a scheduled cron job. Do X]", timestamp: RUN_TS };
    expect(show(seedFollowedRun(hist(), live, { userMessage: um }))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "live"]);
  });

  it("adds only the live turn without a userMessage (older instance or run not journaled yet)", () => {
    expect(show(seedFollowedRun(hist(), live, null))).toEqual(["user:count to 40 slowly", "assistant:1 2 3 … 40", "live"]);
  });
});

describe("usedNodeOf (UX-DEV-6f)", () => {
  const turn = (...calls: Array<[string, Record<string, unknown> | null]>) => ({ steps: calls.map(([name, args]) => ({ name, args })) });
  it("names the computer the chat drove, else null", () => {
    expect(usedNodeOf([turn(["terminal", { command: "ls" }])])).toBeNull();
    expect(usedNodeOf([turn(["computer_use", { action: "click" }])])).toBe("Your computer");
    expect(usedNodeOf([turn(["node_run", { node: "Alex's Mac", command: "ls" }]), turn(["terminal", null])])).toBe("Alex's Mac");
    expect(usedNodeOf([turn(["node_run", { node: "Mac" }]), turn(["computer_use", { action: "x" }])])).toBe("Mac");
  });
});
