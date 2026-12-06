import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountEvents, applySwarmEvent, emptySwarm, type HermesClient, type SessionMessage, type SwarmLivePos, type SwarmMessage, type SwarmState, type SwarmStep } from "@hermes/client";
import {
  buildMemberMessages, cacheGet, cachePut, cleanTask, joinLive, LIVE_GAP_REREAD_MS, LiveGapReads, liveCommitted, mergeReply, NO_TAIL, spliceLive, stableTail, steersTo,
  TRANSCRIPT_ASLEEP_RETRY_MS, TranscriptReads, transcriptPolls, watchPageShown,
  type BuildInput, type LiveRead, type TranscriptEntry,
} from "./use-member-transcript";
import { foldScene, teamScene, transcriptAt } from "./fixtures";
import { transcriptAfter } from "./wire";

const T0 = 1_700_000_000_000;
const user = (id: number, content: string, extra: Partial<SessionMessage> = {}): SessionMessage => ({ id, role: "user", content, timestamp: (T0 + id * 1000) / 1000, ...extra });
const said = (id: number, content: string, calls: Array<[string, string, Record<string, unknown>?]> = []): SessionMessage => ({
  id, role: "assistant", content, timestamp: (T0 + id * 1000) / 1000,
  ...(calls.length ? { tool_calls: calls.map(([cid, name, args]) => ({ id: cid, type: "function", function: { name, arguments: JSON.stringify(args ?? {}) } })) } : {}),
});
const result = (id: number, callId: string, content: string): SessionMessage => ({ id, role: "tool", tool_call_id: callId, content, timestamp: (T0 + id * 1000) / 1000 });
const steerRow = (id: number, content: string) => user(id, content, { display_kind: "steer" });
const step = (name: string, at: number, extra: Partial<SwarmStep> = {}): SwarmStep => ({ name, args: { query: "flights" }, preview: null, at, ...extra });
const mail = (id: number, body: string, to = "m1", kind: SwarmMessage["kind"] = "steer", from = "user"): SwarmMessage => ({ id, from_id: from, to_id: to, kind, body, created_at: T0 / 1000 });

const base = (over: Partial<BuildInput>): BuildInput => ({ rows: [], active: false, waiting: false, steps: [], live: "", held: null, steers: [], readAt: T0 + 60_000, ...over });

describe("mergeReply (transcript reads with the after cursor)", () => {
  it("a full read keeps the rows, cursor and live text", () => {
    const e = mergeReply(null, { messages: [user(1, "Task"), said(2, "On it")], cursor: "c2", live_text: "Searching", status: "running", source: "gateway" }, null, 5);
    expect(e.rows.map((r) => r.id)).toEqual([1, 2]);
    expect(e).toMatchObject({ cursor: "c2", liveText: "Searching", status: "running", source: "gateway", truncated: false, at: 5 });
  });
  it("a cursor read appends only newer rows, never a row twice", () => {
    const a = mergeReply(null, { messages: [user(1, "Task"), said(2, "On it")], cursor: "c2" }, null);
    const b = mergeReply(a, { messages: [said(2, "On it"), said(3, "Found 3 flights")], cursor: "c3" }, "c2");
    expect(b.rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(b.cursor).toBe("c3");
    // Nothing new: the same rows array (memoised views do not recompute).
    const c = mergeReply(b, { messages: [], cursor: "c3" }, "c3");
    expect(c.rows).toBe(b.rows);
  });
  it("an instance without a cursor replaces on every read", () => {
    const a = mergeReply(null, { messages: [user(1, "Task")] }, null);
    const b = mergeReply(a, { messages: [user(1, "Task"), said(2, "Done")] }, null);
    expect(b.cursor).toBeNull();
    expect(b.rows.map((r) => r.id)).toEqual([1, 2]);
  });
  it("rows without ids get their position, so keys stay stable from read to read", () => {
    const rows = [{ role: "user", content: "Task" }, { role: "assistant", content: "Hi" }] as SessionMessage[];
    const a = mergeReply(null, { messages: rows }, null);
    const b = mergeReply(a, { messages: [...rows, { role: "assistant", content: "More" }] }, null);
    expect(a.rows.map((r) => r.id)).toEqual(["r0", "r1"]);
    expect(b.rows.map((r) => r.id)).toEqual(["r0", "r1", "r2"]);
  });
});

describe("joinLive", () => {
  it("joins the read snapshot and the watched deltas without repeating the overlap", () => {
    expect(joinLive("", "abc")).toBe("abc");
    expect(joinLive("abc", "")).toBe("abc");
    expect(joinLive("Hello wor", "Hello world")).toBe("Hello world");
    expect(joinLive("Hello world, h", "ld, how")).toBe("Hello world, how");
    expect(joinLive("Hello wor", "ld")).toBe("Hello world");
    expect(joinLive("Hello world", "world")).toBe("Hello world");
  });
});

describe("spliceLive (the read's live text + the store's deltas, by generation and position, §14.3)", () => {
  const G = 1_763_500_000_000;
  const pos = (over: Partial<SwarmLivePos> = {}): SwarmLivePos => ({ gen: G, start: 0, tail: null, closed: null, closedAt: 0, gaps: 0, ...over });
  /** The read's live text: chars [end - text.length, end) of generation gen. */
  const read = (text: string, end: number, gen = G): LiveRead => ({ text, gen, end });

  it("an older instance (no positions on either side) keeps joinLive exactly", () => {
    for (const [r, l] of [["", "abc"], ["abc", ""], ["Hello wor", "Hello world"], ["Hello world, h", "ld, how"], ["Hello wor", "ld"], ["Hello world", "world"]] as const) {
      expect(spliceLive({ text: r }, { text: l })).toEqual({ text: joinLive(r, l), gen: null, gap: false });
      expect(spliceLive({ text: r, gen: null, end: null }, { text: l, pos: undefined }).text).toBe(joinLive(r, l));
    }
    expect(spliceLive(null, { text: "abc" }).text).toBe("abc");
  });

  it("same generation: the union of the two ranges where they touch or overlap, nothing doubled", () => {
    // read [0,14) + store [9,16): the read's text + the store's from 14.
    expect(spliceLive(read("Hello world, h", 14), { text: "ld, how", pos: pos({ start: 9 }) })).toEqual({ text: "Hello world, how", gen: G, gap: false });
    // They only touch.
    expect(spliceLive(read("Hello ", 6), { text: "world", pos: pos({ start: 6 }) }).text).toBe("Hello world");
    // One holds the other: the longer wins, whichever it is.
    expect(spliceLive(read("Hello", 5), { text: "Hello world", pos: pos() }).text).toBe("Hello world");
    expect(spliceLive(read("Hello world, how", 16), { text: "Hello", pos: pos() }).text).toBe("Hello world, how");
    // Text that repeats itself is placed by position, never by matching words (joinLive would cut "ha ha" short).
    expect(spliceLive(read("ha ha ", 6), { text: "ha ha ha", pos: pos({ start: 3 }) }).text).toBe("ha ha ha ha");
  });

  it("the newest generation wins: an older one's text is persisted (it is in the rows)", () => {
    expect(spliceLive(read("Second reply", 12, G + 7), { text: "First reply", pos: pos() })).toEqual({ text: "Second reply", gen: G + 7, gap: false });
    expect(spliceLive(read("First reply", 11), { text: "Second", pos: pos({ gen: G + 7, closed: G }) })).toEqual({ text: "Second", gen: G + 7, gap: false });
  });

  it("a read of a generation the store saw end (a tool call) shows nothing of it; a newer read shows", () => {
    const closed = pos({ gen: null, closed: G });
    expect(spliceLive(read("Let me look it up.", 18), { text: "", pos: closed })).toEqual({ text: "", gen: null, gap: false });
    expect(spliceLive(read("Found 3", 7, G + 3), { text: "", pos: closed }).text).toBe("Found 3");
    // The store has no positions yet (no delta came): the read's alone.
    expect(spliceLive(read("Typing", 6), { text: "" })).toEqual({ text: "Typing", gen: G, gap: false });
  });

  it("a gap shows what is contiguous and says gap; a read that covers it joins everything", () => {
    const store = { text: "Hello ", pos: pos({ tail: { at: 13, text: "how are you" } }) };
    expect(spliceLive(null, store)).toEqual({ text: "Hello ", gen: G, gap: true });
    expect(spliceLive(read("Hello", 5), store)).toEqual({ text: "Hello ", gen: G, gap: true });
    expect(spliceLive(read("Hello world, how", 16), store)).toEqual({ text: "Hello world, how are you", gen: G, gap: false });
  });

  it("a gap the read proves lost (its live text starts after it) shows from the read on", () => {
    // The store has [0,6) and, past the gap, [105,120); the server's live text now starts at 100.
    const store = { text: "Hello ", pos: pos({ tail: { at: 105, text: "fghij klmnopqrs" } }) };
    expect(spliceLive(read("abcdefghij", 110), store)).toEqual({ text: "abcdefghij klmnopqrs", gen: G, gap: false });
    // A read older than the tail cannot bridge to it: what is contiguous with the read, and a gap.
    expect(spliceLive(read("abcde", 105 - 10), store)).toEqual({ text: "abcde", gen: G, gap: true });
  });

  it("a mixed pair (positions on one side only) falls back to joinLive", () => {
    expect(spliceLive({ text: "Hello wor" }, { text: "Hello world", pos: pos() }).text).toBe("Hello world");
  });

  it("opening a chat mid-reply: the read and the deltas interleave in any order, the text is never repeated or cut", () => {
    const full = "The cheapest flight to Lisbon in May is TAP on the 14th, 182 EUR return, with one bag included. ";
    const R = "run_aaaaaaaaaaaa";
    const ev = (at: number, n: number, gen = G) => ({ swarm_run_id: R, member_id: "m1", delta: full.slice(at, at + n), seq: 1, gen, at });
    // The watch's ring goes out first ([0,40)), then deltas; the read happened at 30 chars, at 55 or at 80.
    const deltas = [ev(0, 40), ev(40, 15), ev(55, 25), ev(80, full.length - 80)];
    for (const readAt of [30, 55, 80]) {
      for (let landsAfter = 0; landsAfter <= deltas.length; landsAfter++) {
        let s: SwarmState = applySwarmEvent(emptySwarm(), "subagent.start", { swarm_run_id: R, member_id: "m1", goal: "Find flights", depth: 1 });
        let got = "";
        let r: LiveRead | null = null;
        deltas.forEach((d, i) => {
          if (i === landsAfter) r = read(full.slice(0, readAt), readAt);
          s = applySwarmEvent(s, "subagent.text", d);
          const m = s.runs[R]!.members.m1!;
          got = spliceLive(r, { text: m.liveText, pos: m.livePos }).text;
          expect(full.startsWith(got)).toBe(true);
          expect(got.length).toBeGreaterThanOrEqual(d.at + d.delta.length);
        });
        expect(got).toBe(full);
      }
    }
  });

  it("a late delta after a tool call never shows again (the read after the tool has it in its rows)", () => {
    const R = "run_aaaaaaaaaaaa";
    let s: SwarmState = applySwarmEvent(emptySwarm(), "subagent.start", { swarm_run_id: R, member_id: "m1", goal: "Find flights", depth: 1 });
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "m1", delta: "Let me ", gen: G, at: 0 });
    s = applySwarmEvent(s, "subagent.tool", { swarm_run_id: R, member_id: "m1", tool_name: "web_search", args: {}, tool_call_id: "t1" });
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "m1", delta: "search.", gen: G, at: 7 });
    const m = s.runs[R]!.members.m1!;
    expect(spliceLive(null, { text: m.liveText, pos: m.livePos }).text).toBe("");
    // A read that raced the tool (still the old generation) adds nothing either.
    expect(spliceLive(read("Let me search.", 14), { text: m.liveText, pos: m.livePos }).text).toBe("");
  });

  it("a reply a late tool event ended streams again from where its deltas resumed: the re-read fills its start", () => {
    const R = "run_aaaaaaaaaaaa";
    const T = 5_000_000;
    let s: SwarmState = applySwarmEvent(emptySwarm(), "subagent.start", { swarm_run_id: R, member_id: "m1", goal: "Find flights", depth: 1 });
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "m1", delta: "Found it: ", gen: G, at: 0 }, T);
    s = applySwarmEvent(s, "subagent.tool", { swarm_run_id: R, member_id: "m1", tool_name: "web_search", args: {}, tool_call_id: "t0" }, T + 50);
    s = applySwarmEvent(s, "subagent.text", { swarm_run_id: R, member_id: "m1", delta: "TAP, 182", gen: G, at: 10 }, T + 2000);
    const m = s.runs[R]!.members.m1!;
    expect(spliceLive(null, { text: m.liveText, pos: m.livePos }).text).toBe("TAP, 182");
    expect(spliceLive(read("Found it: TAP", 13), { text: m.liveText, pos: m.livePos })).toEqual({ text: "Found it: TAP, 182", gen: G, gap: false });
  });

  it("the fixture scene: a read at any moment + the deltas after it show exactly what the helper has written", () => {
    const scene = teamScene("helper-chat", T0);
    const truth = (t: number) => transcriptAt(scene.script, "mac.ui", t)?.live_text ?? "";
    expect(truth(5000)).not.toBe("");
    for (let tRead = 3600; tRead <= 6400; tRead += 175) {
      const r = transcriptAt(scene.script, "mac.ui", tRead)!;
      for (let t = tRead; t <= 6400; t += 125) {
        const m = foldScene(scene, t).swarm.runs[scene.script.o.runId]!.members["mac.ui"]!;
        const got = spliceLive({ text: r.live_text ?? "", gen: r.live_gen, end: r.live_end }, { text: m.liveText, pos: m.livePos });
        expect(got.text).toBe(truth(t));
        expect(got.gap).toBe(false);
      }
    }
  });

  it("mergeReply keeps the read's position", () => {
    const e = mergeReply(null, { messages: [], live_text: "lo", live_gen: G, live_end: 5 }, null);
    expect(e).toMatchObject({ liveText: "lo", liveGen: G, liveEnd: 5 });
    expect(mergeReply(null, { messages: [], live_text: "lo" }, null)).toMatchObject({ liveGen: null, liveEnd: null });
  });
});

describe("liveCommitted (hold what was shown until a read has it)", () => {
  it("the text ended (a step began), or the next reply began in a newer generation while the old one was shown", () => {
    expect(liveCommitted({ text: "abc", gen: 1 }, { text: "", gen: null }, 1)).toBe(true);
    expect(liveCommitted({ text: "abc", gen: null }, { text: "", gen: null }, null)).toBe(true);   // an older instance, as before
    expect(liveCommitted({ text: "abc", gen: 1 }, { text: "x", gen: 2 }, 1)).toBe(true);
    // What was shown was already the newer generation (a read had it): its rows hold the old text, nothing to hold.
    expect(liveCommitted({ text: "abc", gen: 1 }, { text: "x", gen: 2 }, 2)).toBe(false);
    expect(liveCommitted({ text: "abc", gen: 1 }, { text: "abcd", gen: 1 }, 1)).toBe(false);
    expect(liveCommitted({ text: "", gen: 1 }, { text: "x", gen: 2 }, 1)).toBe(false);
    expect(liveCommitted({ text: "abc", gen: null }, { text: "abcd", gen: null }, null)).toBe(false);
  });
});

describe("LiveGapReads (one rate-limited re-read per gap)", () => {
  afterEach(() => { vi.useRealTimers(); });
  const setup = () => {
    vi.useFakeTimers();
    let reads = 0;
    const g = new LiveGapReads(() => { reads++; }, () => Date.now());
    return { g, reads: () => reads };
  };

  it("a gap count that grows asks for one re-read, not sooner than the limit after the chat's first read", async () => {
    const { g, reads } = setup();
    g.update("r:m1", 0, false);          // the chat opened (its first read went out)
    g.update("r:m1", 1, false);
    expect(reads()).toBe(0);
    await vi.advanceTimersByTimeAsync(LIVE_GAP_REREAD_MS - 1);
    expect(reads()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(1);
    g.update("r:m1", 1, false);          // the same count: nothing new to read
    await vi.advanceTimersByTimeAsync(10 * LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(1);
    g.update("r:m1", 2, false);          // a later gap, past the limit: at once
    expect(reads()).toBe(2);
    g.update("r:m1", 3, false);          // and the next one waits for the limit
    expect(reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(3);
  });

  it("a gap the splice shows: one re-read while it stays open; it closing first cancels the read", async () => {
    const { g, reads } = setup();
    g.update("r:m1", 0, false);
    await vi.advanceTimersByTimeAsync(LIVE_GAP_REREAD_MS);
    g.update("r:m1", 0, true);
    expect(reads()).toBe(1);
    g.update("r:m1", 0, true);           // still open after its re-read (new deltas re-render): no second read
    expect(reads()).toBe(1);
    g.update("r:m1", 0, false);
    g.update("r:m1", 0, true);           // a new gap right after: waits for the limit…
    g.update("r:m1", 0, false);          // …and a read that bridged it first cancels it
    await vi.advanceTimersByTimeAsync(10 * LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(1);
    g.update("r:m1", 0, true);           // a gap long after: at once, and once
    g.update("r:m1", 0, true);
    await vi.advanceTimersByTimeAsync(10 * LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(2);
  });

  it("another member, a member that stopped working, or stop: no read left behind", async () => {
    const { g, reads } = setup();
    g.update("r:m1", 0, false);
    g.update("r:m1", 1, false);
    g.update("r:m2", 1, false);          // switched helpers: m1's pending read is dropped, m2 starts fresh
    g.update(null, 1, false);            // m2 stopped working
    await vi.advanceTimersByTimeAsync(10 * LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(0);
    g.update("r:m3", 0, false);
    g.update("r:m3", 1, false);
    g.stop();
    await vi.advanceTimersByTimeAsync(10 * LIVE_GAP_REREAD_MS);
    expect(reads()).toBe(0);
  });
});

describe("buildMemberMessages", () => {
  const task = user(1, "Find the cheapest flight to Lisbon in May");

  it("the task is the parent's words: split off, never the person's bubble", () => {
    const { messages, taskText } = buildMemberMessages(base({ rows: [task, said(2, "Looking now.")] }));
    expect(taskText).toBe("Find the cheapest flight to Lisbon in May");
    expect(messages.map((m) => [m.role, m.content])).toEqual([["assistant", "Looking now."]]);
  });

  it("the run's context pack never shows: only what follows YOUR TASK (markers dropped), else nothing", () => {
    const pack = "RUN CONTEXT (run run_6d424abfcba3; you are member sa-0-0db369fc)\n\nOthers in this run:\n- root: Main chat\n\n"
      + "The user's request in the main chat: Start one helper.\n\nHow to work with the others:\n- board_read shows the shared task list.\n\n"
      + "YOUR TASK:\nCall ask_user with the question 'Which colour do you prefer?' [VIXI steer]\n";
    expect(cleanTask(pack)).toBe("Call ask_user with the question 'Which colour do you prefer?'");
    expect(cleanTask("RUN CONTEXT (run run_x; you are member sa-2)\n\nOthers in this run:\n- root: Main chat")).toBeNull();
    expect(cleanTask("[VIXI note] Check the 3-D Secure redirect")).toBe("Check the 3-D Secure redirect");
    expect(cleanTask("  Plain task  ")).toBe("Plain task");
    const { messages, taskText } = buildMemberMessages(base({ rows: [user(1, pack), said(2, "Asking.")] }));
    expect(taskText).toBe("Call ask_user with the question 'Which colour do you prefer?'");
    expect(messages.some((m) => m.content.includes("RUN CONTEXT"))).toBe(false);
    const bare = buildMemberMessages(base({ rows: [user(1, "RUN CONTEXT (run run_x; you are member sa-2)"), said(2, "On it.")] }));
    expect(bare.taskText).toBeNull();
    expect(bare.messages.map((m) => m.role)).toEqual(["assistant"]);
  });

  it("the lead's update stays a team note; the person's steer becomes their bubble (sent), matched by its words", () => {
    const rows = [task, said(2, "Looking."), steerRow(3, "[LEAD] Use only direct flights"), said(4, "OK."), steerRow(5, "Also check   TAP"), said(6, "Checking TAP.")];
    const { messages } = buildMemberMessages(base({ rows, steers: [mail(10, "Also check TAP")] }));
    const users = messages.filter((m) => m.role === "user");
    expect(users).toHaveLength(2);
    expect(users[0]).toMatchObject({ teamNote: true });
    expect(users[1]).toMatchObject({ id: "steer:0", toHelper: "sent", content: "Also check   TAP" });
    expect(users[1]!.teamNote).toBeFalsy();
  });

  it("a steer the transcript does not have yet shows at the end as pending, then moves into place under the same key", () => {
    const rows = [task, said(2, "Looking.")];
    const steers = steersTo([mail(-5, "Prefer mornings"), mail(3, "Ignore me", "m2"), mail(4, "nope", "m1", "answer")], "m1");
    expect(steers.map((s) => s.body)).toEqual(["Prefer mornings"]);
    const a = buildMemberMessages(base({ rows, steers }));
    expect(a.messages.at(-1)).toMatchObject({ id: "steer:0", role: "user", toHelper: "pending", content: "Prefer mornings" });
    // The real message replaced the local echo and the helper read it.
    const b = buildMemberMessages(base({ rows: [...rows, steerRow(3, "Prefer mornings"), said(4, "Will do.")], steers: [mail(7, "Prefer mornings")] }));
    expect(b.messages.map((m) => m.id)).toContain("steer:0");
    expect(b.messages.find((m) => m.id === "steer:0")).toMatchObject({ toHelper: "sent" });
    expect(b.messages.filter((m) => m.toHelper === "pending")).toHaveLength(0);
  });

  it("live order is the final order: what the helper does after a pending steer streams UNDER its bubble", () => {
    // Working on a loop of commands; the person steers at T0+70s; the helper's next reply (a step, then words) follows it.
    const rows = [task, said(2, "Clearing the old build.", [["call_a", "terminal", { command: "sleep 1" }]]), result(3, "call_a", "ok")];
    const SENT = T0 + 70_000;
    const steers = [mail(-SENT, "Keep dist/.gitkeep")];
    const steps = [
      step("terminal", T0 + 65_000, { callId: "call_b", done: true, durationMs: 1000 }),
      step("terminal", T0 + 72_000, { callId: "call_c", done: true, durationMs: 100 }),
    ];
    const live = buildMemberMessages(base({ rows, active: true, steps, steers, live: "Following your note, I kept", liveSince: T0 + 72_500 }));
    expect(live.messages.map((m) => [m.role, m.toHelper ?? m.status])).toEqual([["assistant", "done"], ["user", "pending"], ["assistant", "streaming"]]);
    // The step before the steer stays in the turn above it; the step and the words after it are under the bubble.
    expect(live.messages[0]!.tools.map((x) => x.callId)).toEqual(["call_a", "call_b"]);
    expect(live.messages[2]).toMatchObject({ id: "live", content: "Following your note, I kept" });
    expect(live.messages[2]!.tools.map((x) => x.callId)).toEqual(["call_c"]);
    // Settled: the transcript has the steer and the reply: the same order, and the reply keeps the live turn's key.
    const done = buildMemberMessages(base({
      rows: [...rows, said(4, "", [["call_b", "terminal"]]), result(5, "call_b", "ok"), steerRow(6, "Keep dist/.gitkeep"), said(7, "", [["call_c", "terminal"]]), result(8, "call_c", "ok"), said(9, "Following your note, I kept it.")],
      active: false, steers: [mail(11, "Keep dist/.gitkeep")],
    }));
    expect(done.messages.map((m) => [m.role, m.toHelper ?? m.status])).toEqual([["assistant", "done"], ["user", "sent"], ["assistant", "done"]]);
    const s1 = stableTail(NO_TAIL, live.messages);
    const s2 = stableTail(s1.state, done.messages);
    expect(s2.messages.map((m) => m.id)).toEqual(s1.messages.map((m) => m.id));
  });

  it("a step whose start reached this screen late does not glue the next reply (after the steer) onto its own", () => {
    // The tick ran 69.0–70.0 s on the instance; its start got here at 69.4 s (a slow frame), its result at 70.02 s; the
    // person steered at 69.6 s; the next reply's step started at 70.05 s. Start + duration (70.4 s) would call that one
    // batch and put the reply above the bubble; the result's arrival says the tick had ended.
    const rows = [task, said(2, "Ticking.")];
    const steers = [mail(-(T0 + 69_600), "Keep dist/.gitkeep")];
    const steps = [
      step("terminal", T0 + 69_400, { callId: "tick", done: true, durationMs: 1000, endAt: T0 + 70_020 }),
      step("terminal", T0 + 70_050, { callId: "note", done: true, durationMs: 20, endAt: T0 + 70_080 }),
    ];
    const { messages } = buildMemberMessages(base({ rows, active: true, steps, steers, live: "Following your note", liveSince: T0 + 70_100 }));
    expect(messages.map((m) => [m.role, m.toHelper ?? m.status])).toEqual([["assistant", "done"], ["user", "pending"], ["assistant", "streaming"]]);
    expect(messages[0]!.tools.map((x) => x.callId)).toEqual(["tick"]);
    expect(messages[2]!.tools.map((x) => x.callId)).toEqual(["note"]);
    // Two calls of one reply (the second started before the first one's result came) still stay together.
    const together = buildMemberMessages(base({ rows, active: true, steers, steps: [
      step("terminal", T0 + 69_000, { callId: "a", done: true, durationMs: 900, endAt: T0 + 70_000 }),
      step("terminal", T0 + 69_010, { callId: "b", done: true, durationMs: 900, endAt: T0 + 70_010 }),
    ] }));
    expect(together.messages[0]!.tools.map((x) => x.callId)).toEqual(["a", "b"]);
  });

  it("words it began before the steer stay above it, with the steps of that same reply; its next reply goes under", () => {
    const rows = [task, said(2, "Start.")];
    const SENT = T0 + 70_000;
    const steers = [mail(-SENT, "Use staging")];
    // It began writing at 69s (before the steer), the text ended when its step started at 71s (same reply).
    const held = { text: "Let me open the site.", at: T0 + 71_000, since: T0 + 69_000 };
    const steps = [step("browser_navigate", T0 + 71_000, { callId: "b", done: true, durationMs: 500 })];
    const a = buildMemberMessages(base({ rows, active: true, held, steps, steers }));
    expect(a.messages.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(a.messages[0]).toMatchObject({ content: "Start.\n\nLet me open the site.", status: "streaming" });
    expect(a.messages[0]!.tools.map((x) => x.callId)).toEqual(["b"]);
    // Its next reply (after that step ended) began after the steer: under the bubble.
    const b = buildMemberMessages(base({ rows, active: true, held, steps, steers, live: "Switching to staging.", liveSince: T0 + 73_000 }));
    expect(b.messages.map((m) => [m.role, m.status])).toEqual([["assistant", "done"], ["user", "done"], ["assistant", "streaming"]]);
    expect(b.messages[2]!.content).toBe("Switching to staging.");
  });

  it("two pending steers each get what followed them; nothing after a steer yet keeps the live turn above it", () => {
    const rows = [task, said(2, "Working.")];
    const steers = [mail(-(T0 + 70_000), "First"), mail(-(T0 + 80_000), "Second")];
    const steps = [step("terminal", T0 + 75_000, { callId: "x", done: true, durationMs: 10 })];
    const { messages } = buildMemberMessages(base({ rows, active: true, steps, steers, live: "On the second one", liveSince: T0 + 85_000 }));
    expect(messages.map((m) => m.toHelper ? `steer:${m.content}` : `turn:${m.content || m.tools.map((x) => x.callId).join()}`))
      .toEqual(["turn:Working.", "steer:First", "turn:x", "steer:Second", "turn:On the second one"]);
    expect(messages.at(-1)).toMatchObject({ id: "live", status: "streaming" });
    expect(messages[2]).toMatchObject({ id: "live:1", status: "done" });
    // A steer it has not acted on yet: the bubble sits last, the turn above it still streams.
    const quiet = buildMemberMessages(base({ rows, active: true, steers: [mail(-(T0 + 90_000), "Later")] }));
    expect(quiet.messages.map((m) => [m.role, m.toHelper ?? m.status])).toEqual([["assistant", "streaming"], ["user", "pending"]]);
  });

  it("pairs a running call with its store result by tool_call_id", () => {
    const rows = [task, said(2, "Searching.", [["call_a", "web_search", { query: "flights" }]])];
    const { messages } = buildMemberMessages(base({ rows, active: true, steps: [step("web_search", T0 + 3000, { callId: "call_a", done: true, result: "3 results", durationMs: 800 })] }));
    const t = messages[0]!.tools;
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ id: "c:call_a", callId: "call_a", status: "done", result: { text: "3 results" } });
  });

  it("a call the store still runs stays running, even with later calls after it (the transcript alone says done)", () => {
    const rows = [task, said(2, "", [["call_t", "terminal", { command: "pnpm test" }]]), said(3, "Reading the log.", [["call_r", "read_file", { path: "a.log" }]]), result(4, "call_r", "ok")];
    const steps = [step("terminal", T0 + 2000, { callId: "call_t", done: false }), step("read_file", T0 + 3000, { callId: "call_r", done: true })];
    const live = buildMemberMessages(base({ rows, active: true, steps })).messages.flatMap((m) => m.tools);
    expect(live.find((x) => x.callId === "call_t")).toMatchObject({ status: "running", endedAt: null });
    expect(live.find((x) => x.callId === "call_r")).toMatchObject({ status: "done" });
    const ended = buildMemberMessages(base({ rows, active: false, steps })).messages.flatMap((m) => m.tools);
    expect(ended.find((x) => x.callId === "call_t")?.status).not.toBe("running");
  });

  it("store steps newer than the read fill the gap on the live turn (newest open one running)", () => {
    const rows = [task, said(2, "Searching.", [["call_a", "web_search"]]), result(3, "call_a", "ok")];
    const steps = [
      step("web_search", T0 + 2500, { callId: "call_a", done: true }),
      step("web_extract", T0 + 70_000, { callId: "call_b", done: true, result: "page" }),
      step("browser_navigate", T0 + 71_000, { callId: "call_c" }),
    ];
    const { messages } = buildMemberMessages(base({ rows, active: true, steps }));
    expect(messages).toHaveLength(1);
    const turn = messages[0]!;
    expect(turn.status).toBe("streaming");
    expect(turn.tools.map((t) => [t.callId, t.status])).toEqual([["call_a", "done"], ["call_b", "done"], ["call_c", "running"]]);
  });

  it("steps without call ids count only when they began after the read", () => {
    const rows = [task, said(2, "Searching.", [["call_a", "web_search"]]), result(3, "call_a", "ok")];
    const { messages } = buildMemberMessages(base({ rows, active: true, steps: [step("web_search", T0 + 1000), step("terminal", T0 + 61_000)] }));
    expect(messages[0]!.tools.map((t) => t.name)).toEqual(["web_search", "terminal"]);
  });

  it("live text streams on the last turn, after its steps", () => {
    const rows = [task, said(2, "Searching.", [["call_a", "web_search"]]), result(3, "call_a", "ok")];
    const { messages } = buildMemberMessages(base({ rows, active: true, live: "The cheapest is TAP at" }));
    const turn = messages[0]!;
    expect(turn.status).toBe("streaming");
    expect(turn.content).toBe("Searching.\n\nThe cheapest is TAP at");
    expect(turn.tools[0]!.textOffset).toBeLessThan(turn.content.indexOf("The cheapest"));
  });

  it("text held since a step started sits before that step", () => {
    const rows = [task, said(2, "Start.")];
    const held = { text: "Let me open the site.", at: T0 + 70_000 };
    const steps = [step("web_search", T0 + 65_000, { callId: "a", done: true }), step("browser_navigate", T0 + 70_500, { callId: "b" })];
    const { messages } = buildMemberMessages(base({ rows, active: true, held, steps }));
    const turn = messages[0]!;
    expect(turn.content).toBe("Start.\n\nLet me open the site.");
    const [a, b] = turn.tools;
    expect(a!.textOffset).toBe("Start.".length);
    expect(b!.textOffset).toBe(turn.content.length);
  });

  it("an active helper with only its task gets an empty live turn (Thinking…); a waiting one does not", () => {
    const a = buildMemberMessages(base({ rows: [task], active: true }));
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toMatchObject({ id: "live", role: "assistant", status: "streaming", content: "" });
    const b = buildMemberMessages(base({ rows: [task, said(2, "Asked the person.")], active: true, waiting: true }));
    expect(b.messages).toHaveLength(1);
    expect(b.messages[0]!.status).toBe("done");
  });

  it("a finished helper shows no live turn and ignores stale live text", () => {
    const { messages } = buildMemberMessages(base({ rows: [task, said(2, "All done.")], active: false, live: "ghost" }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ status: "done", content: "All done." });
  });

  it("tool ids are stable from read to read (no re-mounts)", () => {
    const rows = [task, said(2, "Go.", [["call_a", "web_search"], ["", "terminal"]])];
    const a = buildMemberMessages(base({ rows }));
    const b = buildMemberMessages(base({ rows: [...rows] }));
    expect(a.messages[0]!.tools.map((t) => t.id)).toEqual(b.messages[0]!.tools.map((t) => t.id));
    expect(a.messages[0]!.id).toBe(b.messages[0]!.id);
  });
});

describe("stableTail", () => {
  it("the live turn and the real turn that replaces it share one key", () => {
    const task = user(1, "Task");
    const one = buildMemberMessages(base({ rows: [task], active: true }));
    const r1 = stableTail(NO_TAIL, one.messages);
    expect(r1.messages[0]!.id).toBe("live0");
    const two = buildMemberMessages(base({ rows: [task, said(2, "Working on it.")], active: true }));
    const r2 = stableTail(r1.state, two.messages);
    expect(r2.messages[0]).toMatchObject({ id: "live0", content: "Working on it." });
    // It keeps that key on later reads; the next live turn gets a new one.
    const three = buildMemberMessages(base({ rows: [task, said(2, "Working on it."), steerRow(3, "[LEAD] more"), ], active: true }));
    const r3 = stableTail(r2.state, three.messages);
    expect(r3.messages.map((m) => m.id)).toEqual(["live0", "3", "live1"]);
  });
});

describe("transcript cache", () => {
  it("keeps the last 10 members per client (least recently used goes first)", () => {
    const client = {};
    const e = (n: number): TranscriptEntry => ({ rows: [], cursor: String(n), liveText: "", status: null, source: null, truncated: false, at: n });
    for (let i = 0; i < 10; i++) cachePut(client, `k${i}`, e(i));
    expect(cacheGet(client, "k0")?.cursor).toBe("0"); // k0 is now the most recent
    cachePut(client, "k10", e(10));
    expect(cacheGet(client, "k1")).toBeNull();
    expect(cacheGet(client, "k0")?.cursor).toBe("0");
    expect(cacheGet({}, "k0")).toBeNull(); // another account never sees it
  });
});

describe("buildMemberMessages: what a finished turn reads as", () => {
  it("a contract reply reads as its summary; a blank finished turn is dropped (no lone copy button)", () => {
    const { messages } = buildMemberMessages(base({
      rows: [user(1, "Test the login"), said(2, "Running the tests."), said(3, ""), said(4, '{"status":"done","summary":"13 of 15 passed.\\n\\nThe login test timed out."}')],
    }));
    const turns = messages.filter((m) => m.role === "assistant").map((m) => m.content);
    expect(turns).toEqual(["Running the tests.\n\n13 of 15 passed.\n\nThe login test timed out."]);
    // A turn with nothing in it at all (an empty assistant row on its own after a steer) is not shown.
    const lone = buildMemberMessages(base({ rows: [user(1, "Test the login"), said(2, "On it."), user(3, "Hurry", { display_kind: "steer" }), said(4, "")] }));
    expect(lone.messages.filter((m) => m.role === "assistant" && !m.content).length).toBe(0);
  });
});

describe("transcript reads while helpers wait or the instance sleeps (review findings 14, 18)", () => {
  afterEach(() => { vi.useRealTimers(); });
  const asleepErr = () => Object.assign(new Error("asleep"), { status: 503, code: "asleep" });
  /** A recording exec: each read's key and no-wake flag; `hold` keeps reads in flight until released. */
  const recorder = () => {
    const calls: Array<{ k: string; noWake: boolean }> = [];
    const pending: Array<{ ok: () => void; fail: (e: unknown) => void }> = [];
    const exec = (k: string, noWake: boolean) => {
      calls.push({ k, noWake });
      return new Promise<void>((ok, fail) => pending.push({ ok: () => ok(), fail }));
    };
    return { calls, pending, exec };
  };

  it("the fallback poll runs only for a helper that runs and waits on nothing", () => {
    expect(transcriptPolls({ status: "running", waitingOn: null }, false)).toBe(true);
    expect(transcriptPolls({ status: "queued", waitingOn: { kind: "slot" } }, false)).toBe(false);
    expect(transcriptPolls({ status: "waiting", waitingOn: { kind: "time", until: 1 } }, false)).toBe(false);
    expect(transcriptPolls({ status: "running", waitingOn: { kind: "approval" } }, false)).toBe(false);
    expect(transcriptPolls({ status: "done", waitingOn: null }, false)).toBe(false);
    expect(transcriptPolls(undefined, false)).toBe(false);
    // A read newer than the store said it ended (a lost subagent.complete): no poll.
    expect(transcriptPolls({ status: "running", waitingOn: null }, true)).toBe(false);
  });

  it("the first read of a helper may wake the instance; every later read is no-wake", async () => {
    const r = recorder();
    const reads = new TranscriptReads(r.exec, () => "run:m1");
    reads.read("run:m1");
    r.pending.shift()!.ok(); await Promise.resolve(); await Promise.resolve();
    reads.read("run:m1");
    r.pending.shift()!.ok(); await Promise.resolve(); await Promise.resolve();
    reads.read("run:m1", { wake: true });   // Retry: the person asked
    expect(r.calls).toEqual([{ k: "run:m1", noWake: false }, { k: "run:m1", noWake: true }, { k: "run:m1", noWake: false }]);
  });

  it("a read asked for during one in flight runs right after it (the final read after subagent.complete)", async () => {
    const r = recorder();
    const reads = new TranscriptReads(r.exec, () => "run:m1");
    reads.read("run:m1");              // the first read
    r.pending.shift()!.ok(); await new Promise((x) => setTimeout(x, 0));
    reads.read("run:m1");              // a poll read in flight
    reads.read("run:m1");              // the final read, asked for meanwhile
    reads.read("run:m1");              // (several asks collapse into one)
    expect(r.calls).toHaveLength(2);
    r.pending.shift()!.ok(); await new Promise((x) => setTimeout(x, 0));
    expect(r.calls).toHaveLength(3);   // not dropped
    r.pending.shift()!.ok(); await new Promise((x) => setTimeout(x, 0));
    expect(r.calls).toHaveLength(3);
  });

  it("an asleep answer pauses reads (the poll reads nothing) until the instance runs again", async () => {
    const events = new AccountEvents();
    const r = recorder();
    const reads = new TranscriptReads(r.exec, () => "run:m1", () => events);
    reads.read("run:m1");
    r.pending.shift()!.ok(); await new Promise((x) => setTimeout(x, 0));
    reads.read("run:m1");
    r.pending.shift()!.fail(asleepErr()); await new Promise((x) => setTimeout(x, 0));
    expect(reads.isPaused("run:m1")).toBe(true);
    reads.read("run:m1"); reads.read("run:m1");
    expect(r.calls).toHaveLength(2);   // paused: nothing goes out
    events.instanceUpdated({ status: "waking" });
    expect(r.calls).toHaveLength(2);
    events.instanceUpdated({ status: "running" });
    expect(r.calls).toEqual([{ k: "run:m1", noWake: false }, { k: "run:m1", noWake: true }, { k: "run:m1", noWake: true }]);
    expect(reads.isPaused("run:m1")).toBe(false);
    reads.stop();
    expect(events.listenerCount()).toBe(0);
  });

  it("without account events an asleep pause retries after a minute; stop leaves no timer", async () => {
    vi.useFakeTimers();
    const r = recorder();
    const reads = new TranscriptReads(r.exec, () => "run:m1");
    reads.read("run:m1");
    r.pending.shift()!.ok(); await vi.advanceTimersByTimeAsync(0);
    reads.read("run:m1");
    r.pending.shift()!.fail(asleepErr()); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_ASLEEP_RETRY_MS - 1000);
    expect(r.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.calls).toHaveLength(3);
    r.pending.shift()!.fail(asleepErr()); await vi.advanceTimersByTimeAsync(0);
    reads.stop();
    await vi.advanceTimersByTimeAsync(5 * TRANSCRIPT_ASLEEP_RETRY_MS);
    expect(r.calls).toHaveLength(3);
  });

  it("transcriptAfter sends the cursor and no-wake to the client", async () => {
    const transcript = vi.fn(async () => ({ messages: [] }));
    const client = { swarm: { transcript } } as unknown as HermesClient;
    await transcriptAfter(client, "run", "m1", null);
    await transcriptAfter(client, "run", "m1", "c2", { noWake: true });
    expect(transcript.mock.calls).toEqual([["run", "m1", undefined], ["run", "m1", { after: "c2", noWake: true }]]);
  });
});

describe("watchPageShown (review: watch renewals while the helper chat is hidden)", () => {
  it("says hidden only after the grace, shown at once, and leaves no timer or listener", async () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    const seen: boolean[] = [];
    const stop = watchPageShown(doc as unknown as Document, (v) => seen.push(v), 10_000);
    expect(seen).toEqual([true]);
    doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(9_000);
    doc.visibilityState = "visible"; doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toEqual([true, true]);
    doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual([true, true, false]);
    doc.visibilityState = "visible"; doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, true, false, true]);
    stop();
    doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toHaveLength(4);
    vi.useRealTimers();
  });
});

describe("coderSteps", () => {
  it("drops the seeded plain-words step of a coding agent (its chat has the real tool rows), keeps tool steps and other helpers' steps", async () => {
    const { coderSteps } = await import("./use-member-transcript");
    const plain = { name: "Waiting for you: Bash wants to run", args: null, preview: "Waiting for you: Bash wants to run", at: 1 };
    const tool = { name: "terminal", args: { command: "ls" }, preview: "ls", at: 2 };
    expect(coderSteps({ id: "coder:claude-code-1", steps: [plain, tool] })).toEqual([tool]);
    expect(coderSteps({ id: "m1", steps: [plain, tool] })).toEqual([plain, tool]);
    expect(coderSteps(undefined)).toEqual([]);
  });
});
