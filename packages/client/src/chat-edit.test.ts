import { describe, expect, it } from "vitest";
import {
  canSendNow, editRefusal, holdSteers, releaseHeld, markSendNow, messagesBefore, nextQueued, queuedSteers, removeSteer, setSteerState, steerItem, steersAfterTurn, storedUserId, editSteer, steersToKeep, restoreSteers,
} from "./chat-edit";

const u = (id: string, content: string) => ({ id, role: "user" as const, content });
const a = (id: string, content = "ok") => ({ id, role: "assistant" as const, content });

describe("storedUserId", () => {
  const stored = [u("1", "hi"), a("2"), u("3", "plan paris"), a("4"), u("5", "and rome"), a("6")];
  it("uses a history bubble's own id", () => {
    expect(storedUserId(stored, [], "3")).toBe(3);
  });
  it("matches a bubble sent in this tab by position from the newest and text", () => {
    const local = [u("1", "hi"), a("2"), u("3", "plan paris"), a("4"), u("u_x", "and rome"), a("a_y")];
    expect(storedUserId(local, stored, "u_x")).toBe(5);
  });
  it("gives up when the stored history no longer agrees", () => {
    const local = [u("1", "hi"), a("2"), u("u_x", "something else"), a("a_y")];
    expect(storedUserId(local, stored, "u_x")).toBeNull();
    expect(storedUserId(local, stored, "nope")).toBeNull();
  });
});

describe("messagesBefore / editRefusal", () => {
  it("cuts the thread at the message", () => {
    const ms = [u("1", "hi"), a("2"), u("3", "x"), a("4")];
    expect(messagesBefore(ms, "3").map((m) => m.id)).toEqual(["1", "2"]);
    expect(messagesBefore(ms, "zz")).toBe(ms);
  });
  it("maps refusals to copy", () => {
    expect(editRefusal("run_active")).toBe("busy");
    expect(editRefusal("helpers_running")).toBe("helpersBusy");
    expect(editRefusal("not_rewindable")).toBe("cantEdit");
    expect(editRefusal("other")).toBeNull();
  });
});

describe("steer queue", () => {
  it("delivered items leave at turn end, unread text comes back queued, sending ones are queued", () => {
    let list = [steerItem("s1", " also rome "), steerItem("s1", "and nice"), steerItem("s2", "other chat")];
    expect(list[0]!.text).toBe("also rome");
    list = setSteerState(list, list[0]!.id, "delivered");
    const after = steersAfterTurn(list, "s1", "also rome");
    expect(after.map((x) => [x.sessionId, x.text, x.state])).toEqual([
      ["s1", "also rome", "queued"], ["s1", "and nice", "queued"], ["s2", "other chat", "sending"],   // typing order is kept
    ]);
    // Read but not named on the terminal event: it may never have been answered (a steer that cut a tool call, then the turn
    // ended: owner 2026-11-25), so it comes back marked `taken` and the queue checks the transcript before sending it again.
    expect(steersAfterTurn(setSteerState(list, list[1]!.id, "delivered"), "s1", null).filter((x) => x.sessionId === "s1").map((x) => [x.text, x.state, x.taken])).toEqual([["also rome", "queued", true], ["and nice", "queued", true]]);
    // Taken while the turn was finishing: comes back once, as the pending text
    const racing = [steerItem("s1", "late one")];
    expect(steersAfterTurn(racing, "s1", "late one").map((x) => [x.text, x.state])).toEqual([["late one", "queued"]]);
  });
  it("after a user Stop, waiting steers are held (Not sent) and never go out by themselves", () => {
    const q = steerItem("s1", "queued one", "queued"), d = steerItem("s1", "read me", "delivered"), other = steerItem("s2", "x", "queued");
    const now = { ...steerItem("s1", "now one", "interrupting"), now: true }, taken = { ...steerItem("s1", "taken", "interrupting"), taken: true };
    let list = holdSteers([q, d, other, now, taken], "s1");
    expect(list.map((x) => [x.text, x.state])).toEqual([["queued one", "held"], ["read me", "delivered"], ["x", "queued"], ["now one", "held"]]);
    // The stopped turn ends: what it never read comes back, and is held too.
    list = holdSteers(steersAfterTurn(list, "s1", "read me"), "s1");
    expect(list.filter((x) => x.sessionId === "s1").map((x) => [x.text, x.state])).toEqual([["queued one", "held"], ["read me", "held"], ["now one", "held"]]);
    expect(nextQueued(list, "s1")).toBeNull();
    expect(canSendNow(list[0]!)).toBe(true);
    const released = releaseHeld(list, list[0]!.id);
    expect(nextQueued(released, "s1")).toMatchObject({ text: "queued one", now: true });
  });
  it("a message typed after Stop is not held: only what waited when Stop was pressed", () => {
    const q = steerItem("s1", "before stop", "queued");
    const waiting = new Set([q.text]);
    let list = holdSteers([q], "s1", waiting);
    // Typed while the stopped turn was still ending: it went to the turn as a steer.
    list = [...list, steerItem("s1", "after stop")];
    list = holdSteers(steersAfterTurn(list, "s1", null), "s1", waiting);
    expect(list.map((x) => [x.text, x.state])).toEqual([["before stop", "held"], ["after stop", "queued"]]);
    expect(nextQueued(list, "s1")).toMatchObject({ text: "after stop" });
    // A pending text joining a waiting one is held.
    const d = steerItem("s1", "read me", "delivered");
    const joined = holdSteers(steersAfterTurn([d], "s1", "read me\nand more"), "s1", new Set(["read me"]));
    expect(joined.map((x) => x.state)).toEqual(["held"]);
  });
  it("sends the oldest queued item of the open chat next; edit and remove", () => {
    const q1 = steerItem("s1", "one", "queued"), q2 = steerItem("s1", "two", "queued"), d = steerItem("s1", "d", "delivered");
    const list = [d, q1, q2, steerItem("s2", "x", "queued")];
    expect(nextQueued(list, "s1")).toBe(q1);
    expect(nextQueued(removeSteer(list, q1.id), "s1")).toBe(q2);
    expect(nextQueued(list, null)).toBeNull();
  });
  it("edit in place keeps the item's place in line; emptied, it leaves; the queue waits while one is being edited", () => {
    const q1 = steerItem("s1", "one", "queued"), q2 = steerItem("s1", "two", "queued"), q3 = steerItem("s1", "three", "queued");
    let list = editSteer([q1, q2, q3], q2.id, "  two, but shorter ");
    expect(list.map((x) => x.text)).toEqual(["one", "two, but shorter", "three"]);
    expect(nextQueued(list, "s1", q2.id)).toBeNull();          // editing: nothing goes until Save or Cancel
    expect(nextQueued(list, "s1", "other")!.text).toBe("one");
    expect(nextQueued(list, "s1", steerItem("s2", "x", "queued").id)!.text).toBe("one");
    list = editSteer(list, q1.id, "   ");
    expect(list.map((x) => x.text)).toEqual(["two, but shorter", "three"]);
    const d = steerItem("s1", "with the turn", "delivered");
    expect(editSteer([d], d.id, "changed")[0]!.text).toBe("with the turn");   // the turn has it: not editable
  });
  it("Send now: the item goes first once the interrupted turn ends, whether it comes back as pending or was already read", () => {
    const q = steerItem("s1", "queued one", "queued"), d = steerItem("s1", "look at the logs", "delivered");
    let list = [q, d, steerItem("s1", "on its way")];
    expect(canSendNow(list[2]!)).toBe(false);
    list = markSendNow(list, list[2]!.id);              // not while it is still sending
    expect(list[2]!.state).toBe("sending");
    list = markSendNow(list, d.id);
    expect(list[1]).toMatchObject({ state: "interrupting", now: true });
    expect(canSendNow(list[1]!)).toBe(false);           // not twice
    // The run never read it: it comes back as pending_steer and that item goes first
    const a = steersAfterTurn(list, "s1", "look at the logs");
    expect(a.map((x) => [x.text, x.state, !!x.now])).toEqual([
      ["look at the logs", "queued", true], ["queued one", "queued", false], ["on its way", "queued", false],
    ]);
    expect(nextQueued(a, "s1")!.text).toBe("look at the logs");
    // The run had already stored it as a steer but Send now cancelled the turn before it answered (staging, 2026-11-23: the
    // message was never answered): it goes again, first, so it IS answered (a repeated bubble beats silence)
    const b = steersAfterTurn(list, "s1", null);
    expect(b.map((x) => [x.text, !!x.now])).toEqual([["look at the logs", true], ["queued one", false], ["on its way", false]]);
    expect(nextQueued(b, "s1")!.text).toBe("look at the logs");
  });
  it("Send now on a queued item (the turn could not take it) jumps the queue", () => {
    const q1 = steerItem("s1", "first", "queued"), q2 = steerItem("s1", "urgent", "queued");
    const list = steersAfterTurn(markSendNow([q1, q2], q2.id), "s1", null);
    expect(nextQueued(list, "s1")!.text).toBe("urgent");
  });
});

describe("queuedSteers: an accepted steer leaves the queue", () => {
  it("lists what is not with the turn yet, for this chat only", () => {
    const a = { ...steerItem("s1", "one"), state: "delivered" as const };
    const b = steerItem("s1", "two", "queued");
    const c = steerItem("s1", "three");
    const d = steerItem("s2", "other", "queued");
    expect(queuedSteers([a, b, c, d], "s1").map((x) => x.text)).toEqual(["two", "three"]);
    expect(queuedSteers([a, b], null)).toEqual([]);
  });
});

describe("the queue survives a reload", () => {
  it("keeps queued and held items, drops what is with the turn, and reads back only well-formed items", () => {
    const q = steerItem("s1", "next", "queued"), h = { ...steerItem("s1", "held one", "queued"), state: "held" as const };
    const kept = steersToKeep([q, h, steerItem("s1", "sending"), steerItem("s1", "d", "delivered"), steerItem("s1", "i", "interrupting")]);
    expect(kept.map((x) => x.text)).toEqual(["next", "held one"]);
    const back = restoreSteers(JSON.parse(JSON.stringify(kept)));
    expect(back).toEqual(kept);
    expect(restoreSteers(null)).toEqual([]);
    expect(restoreSteers([{ id: "a", sessionId: "s", text: "x", state: "sending" }, { id: 1, sessionId: "s", text: "x", state: "queued" }, { id: "b", sessionId: "s", text: " ", state: "queued" }])).toEqual([]);
  });
});
