// Two steers, Send now on one of them, the turn ends `run.cancelled`: BOTH messages must end up answered, each sent at most
// once as its own message, the Send-now one first (owner 2026-11-24: "when I press Send now with 2 steers one of them is gone").
// Pure logic: steersAfterTurn + nextQueued + the idle effect's "taken" check, with a stored transcript the way the instance keeps it.
import { describe, expect, it } from "vitest";
import { canSendNow, markSendNow, nextQueued, removeSteer, setSteerState, steerAnswered, steerItem, steersAfterTurn, type SteerItem, type SteerState } from "./chat-edit";

type Row = { role: string; content: string; display_kind?: string };
const OOB = (t: string): Row => ({ role: "user", content: `[OUT-OF-BAND USER MESSAGE - direct]\n${t}\n[/OUT-OF-BAND USER MESSAGE]`, display_kind: "steer" });
const STATES: SteerState[] = ["delivered", "queued", "sending"];
const PAIRS: Array<[string, string]> = [["first steer", "second steer"], ["ok", "ok go on"], ["go", "ok go"]];

function simulate(texts: [string, string], states: [SteerState, SteerState], on: 0 | 1 | null, read: [boolean, boolean], pendingMode: "exact" | "none") {
  let list: SteerItem[] = texts.map((t, i) => setSteerState([steerItem("s", t)], "x", "sending").length ? { ...steerItem("s", t), state: states[i]! } : steerItem("s", t));
  if (on !== null) {
    if (!canSendNow(list[on]!)) return null;
    list = markSendNow(list, list[on]!.id);
  }
  const rows: Row[] = [{ role: "user", content: "the task" }, { role: "assistant", content: "" }];
  texts.forEach((t, i) => { if (states[i] === "delivered" && read[i]) rows.push(OOB(t)); });
  rows.push({ role: "assistant", content: "Operation interrupted: waiting for model response (2.0s elapsed)." });
  const unread = texts.filter((t, i) => states[i] === "delivered" && !read[i]);
  const pending = pendingMode === "exact" && unread.length ? unread.join("\n") : null;
  list = steersAfterTurn(list, "s", pending, true);
  const sent: string[] = [];
  for (let guard = 0; guard < 6; guard++) {
    const q = nextQueued(list, "s");
    if (!q) break;
    list = removeSteer(list, q.id);
    if (q.taken && steerAnswered(rows, q.text)) continue;
    sent.push(q.text);
    rows.push({ role: "user", content: q.text }, { role: "assistant", content: `answer to ${q.text}` });
  }
  return { sent, rows, left: list };
}

describe("two steers + Send now: nothing lost, nothing doubled, Send now first", () => {
  for (const texts of PAIRS) for (const sa of STATES) for (const sb of STATES) for (const on of [0, 1, null] as const)
    for (const ra of [false, true]) for (const rb of [false, true]) for (const pm of ["exact", "none"] as const) {
      const name = `${JSON.stringify(texts)} A=${sa} B=${sb} sendNow=${on === null ? "-" : "AB"[on]} read=${+ra}${+rb} pending=${pm}`;
      it(name, () => {
        const r = simulate(texts, [sa, sb], on, [ra, rb], pm);
        if (!r) return;   // Send now cannot be pressed on a `sending` item
        for (const t of texts) {
          expect(steerAnswered(r.rows, t), `${t} is answered`).toBe(true);
          expect(r.sent.filter((x) => x === t).length, `${t} sent at most once`).toBeLessThanOrEqual(1);
        }
        expect(r.left).toEqual([]);
        if (on !== null) expect(r.sent[0]).toBe(texts[on]);
        // without Send now they go in the order typed
        if (on === null && r.sent.length === 2) expect(r.sent).toEqual([...texts]);
      });
    }
});

describe("steerAnswered looks at order and role, not at substrings of a reply", () => {
  it("an answer to a LATER message is not an answer to this steer", () => {
    const rows: Row[] = [{ role: "user", content: "task" }, OOB("second steer"), { role: "assistant", content: "Operation interrupted: x" }, { role: "user", content: "first steer" }, { role: "assistant", content: "answer to first steer" }];
    expect(steerAnswered(rows, "second steer")).toBe(false);
    expect(steerAnswered(rows, "first steer")).toBe(true);
  });
  it("a reply that merely contains the steer's words does not answer an unanswered steer", () => {
    const rows: Row[] = [{ role: "user", content: "task" }, OOB("apple"), { role: "assistant", content: "" }, { role: "user", content: "another" }, { role: "assistant", content: "I like apple pie" }];
    expect(steerAnswered(rows, "apple")).toBe(false);
  });
  it("two steers read together share the turn's answer", () => {
    const rows: Row[] = [{ role: "user", content: "task" }, OOB("A one"), OOB("B two"), { role: "assistant", content: "done both" }];
    expect(steerAnswered(rows, "A one")).toBe(true);
    expect(steerAnswered(rows, "B two")).toBe(true);
  });
});
