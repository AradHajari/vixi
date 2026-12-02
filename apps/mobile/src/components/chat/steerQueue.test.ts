// The phone's steer queue (owner 2026-12-02): a message sent while Vixi works waits in the queue, editable in place, and
// goes when the turn is done; Send now steers it in; Stop holds it; each chat's queue is kept on the phone.
import { readFileSync } from "node:fs";
import { editSteer, holdSteers, nextQueued, releaseHeld, restoreSteers, steerItem, steersToKeep } from "@hermes/client";
import { describe, expect, it } from "vitest";

const chat = readFileSync(new URL("../../lib/useChat.ts", import.meta.url), "utf8");
const row = readFileSync(new URL("./SteerQueue.tsx", import.meta.url), "utf8");

describe("phone steer queue", () => {
  it("sending while Vixi works only queues; Send now is the one path to the running turn", () => {
    expect(chat).toContain(`setSteers((l) => [...l, steerItem(sid, text, "queued")])`);
    expect([...chat.matchAll(/deliverRef\.current\(|void deliver\(/g)].length).toBe(1);   // only steerNow delivers
    expect(chat).toContain("nextQueued(steers, sessionId, editingSteer)");
    expect(chat).toContain("holdSteers(l, sid)");
    expect(chat).toContain("if (restoredSteers.current.has(q.id))");   // a kept queue waits until the instance says nothing runs
  });
  it("rows: Send now, Edit (in place), Remove; held rows: Send now, Discard", () => {
    for (const id of ["steer-send-now", "steer-edit", "steer-remove", "steer-edit-input", "steer-edit-save", "steer-held-send", "steer-held-discard"]) expect(row).toContain(id);
  });
  it("3 queued, edit one, remove one, Stop holds the rest, Send now on a held one sends it next, kept across a restart", () => {
    const [a, b, c] = ["one", "two", "three"].map((t) => steerItem("s", t, "queued"));
    let l = editSteer([a!, b!, c!], b!.id, "two (edited)");
    expect(nextQueued(l, "s", b!.id)).toBeNull();
    l = l.filter((x) => x.id !== a!.id);
    expect(nextQueued(l, "s")!.text).toBe("two (edited)");
    l = holdSteers(l, "s") as typeof l;
    expect(nextQueued(l, "s")).toBeNull();
    l = releaseHeld(l, c!.id) as typeof l;
    expect(nextQueued(l, "s")!.text).toBe("three");
    expect(restoreSteers(JSON.parse(JSON.stringify(steersToKeep(l)))).map((x) => [x.text, x.state])).toEqual([["two (edited)", "held"], ["three", "queued"]]);
  });
});
