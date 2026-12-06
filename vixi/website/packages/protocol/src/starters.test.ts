import { describe, expect, it } from "vitest";
import { partialPatch } from "./partial.ts";
import { Settings, DEFAULT_SETTINGS } from "./index.ts";
import {
  afterConnect, catalogStarter, CONNECT_PENDING_MS, nearDuplicate, parseModelStarters, pickStarters,
  type PickConnection, type PickInput, type Starter,
} from "./starters.ts";

const conn = (id: string, over: Partial<PickConnection> = {}): PickConnection => ({
  id, name: id[0]!.toUpperCase() + id.slice(1), kind: id === "duffel" ? "secret" : "oauth", state: "not_connected", configured: true, ...over,
});
/** A fresh account on an environment where every one-tap app is configured. */
const fresh = (): PickConnection[] => ["google", "microsoft", "slack", "github", "duffel"].map((id) => conn(id));
const input = (over: Partial<PickInput> = {}): PickInput => ({ connections: fresh(), interests: [], role: null, recent: [], seed: 0, ...over });
const keys = (s: Starter[]) => s.map((x) => x.key);

/** The UX-ACC-19 invariant: nothing that needs an unconnected app, unless it is the (single) connect-first tile. */
function assertInvariant(out: Starter[], connections: PickConnection[] | null) {
  const connected = new Set((connections ?? []).filter((c) => c.state === "connected" && !c.needsReconnect).map((c) => c.id));
  for (const s of out) {
    const needs = catalogStarter(s.key)?.needs ?? [];
    if (needs.length && !needs.some((n) => connected.has(n))) expect(s.connect, `${s.key} needs ${needs}`).toBeDefined();
    if (s.uses) expect(connected.has(s.uses)).toBe(true);
  }
  expect(out.filter((s) => s.connect).length).toBeLessThanOrEqual(1);
}

describe("pickStarters", () => {
  it("new user: 4 tiles, no unmet-needs tile without connect, one connect-first (Google), an anchor, no Duffel", () => {
    const out = pickStarters(input());
    expect(out).toHaveLength(4);
    assertInvariant(out, fresh());
    expect(out.filter((s) => s.connect)).toHaveLength(1);
    expect(out[3]!.connect).toEqual({ id: "google", name: "Google" });
    expect(out[3]!.key).toBe("email");
    expect(keys(out).some((k) => k === "research" || k === "trip")).toBe(true);
    expect(keys(out)).not.toContain("flight");
    expect(out.some((s) => s.connect?.id === "duffel")).toBe(false);
  });

  it("travel + research: plan a trip and research, then Catch up on email · Connect Google", () => {
    const out = pickStarters(input({ interests: ["travel", "research"] }));
    expect(keys(out)).toEqual(expect.arrayContaining(["trip", "research"]));
    expect(keys(out)).not.toContain("flight");
    expect(out[3]).toMatchObject({ key: "email", connect: { id: "google" } });
    assertInvariant(out, fresh());
  });

  it("Google connected + email interest: email and calendar work now, no connect-first for Google", () => {
    const connections = fresh().map((c) => (c.id === "google" ? { ...c, state: "connected" as const } : c));
    const out = pickStarters(input({ connections, interests: ["email"] }));
    expect(keys(out)).toEqual(expect.arrayContaining(["email", "calendar"]));
    expect(out.find((s) => s.key === "email")!.connect).toBeUndefined();
    expect(out.some((s) => s.connect?.id === "google")).toBe(false);
    expect(out).toHaveLength(4);
    assertInvariant(out, connections);
  });

  it("connections unknown: no connect-first and no entry that needs an app", () => {
    const out = pickStarters(input({ connections: null, interests: ["email", "work", "coding"] }));
    expect(out).toHaveLength(4);
    expect(out.some((s) => s.connect)).toBe(false);
    expect(out.every((s) => !catalogStarter(s.key)?.needs?.length)).toBe(true);
  });

  it("an unconfigured app is never offered", () => {
    const connections = fresh().map((c) => (c.id === "google" ? { ...c, configured: false } : c));
    expect(pickStarters(input({ connections }))[3]!.connect).toEqual({ id: "microsoft", name: "Microsoft" });
    const none = fresh().map((c) => (c.id === "google" || c.id === "microsoft" ? { ...c, configured: false } : c));
    const out = pickStarters(input({ connections: none }));
    expect(out.some((s) => s.connect?.id === "google" || s.connect?.id === "microsoft")).toBe(false);
    expect(out).toHaveLength(4);
    assertInvariant(out, none);
  });

  it("Google that needs a reconnect counts as not connected", () => {
    const connections = fresh().map((c) => (c.id === "google" ? { ...c, state: "connected" as const, needsReconnect: true } : c));
    const out = pickStarters(input({ connections, interests: ["email"] }));
    expect(out.find((s) => s.key === "email")?.connect?.id).toBe("google");
    expect(keys(out)).not.toContain("calendar");
    assertInvariant(out, connections);
  });

  it("interest-matched connect-first: work → Slack", () => {
    const out = pickStarters(input({ interests: ["work"] }));
    expect(out[3]).toMatchObject({ key: "slack", connect: { id: "slack" } });
  });

  it("teacher: the three teacher tiles (same texts as before) plus one general tile", () => {
    const out = pickStarters(input({ role: "teacher" }));
    expect(out).toHaveLength(4);
    expect(out.slice(0, 3).map((s) => [s.text, s.action])).toEqual([
      ["Make a quiz with answer key", "send"], ["Grade a stack of worksheets", "grade-files"], ["Grade my Google Classroom assignment", "grade-lms"],
    ]);
    expect(out[3]!.connect).toBeUndefined();
    expect(catalogStarter(out[3]!.key)?.needs).toBeUndefined();
    const student = pickStarters(input({ role: "student" }));
    expect(student[1]).toMatchObject({ key: "studentQuiz", action: "prefill", text: "Quiz me on " });
  });

  it("skips a near-duplicate of a recent chat", () => {
    const base = pickStarters(input({ connections: null }));
    expect(keys(base)).toContain("trip");
    const out = pickStarters(input({ connections: null, recent: ["Lisbon 3 days: where to stay and what to see"] }));
    expect(keys(out)).not.toContain("trip");
    expect(keys(out)).toContain("research");
  });

  it("keeps an anchor even when both research and trip were recent", () => {
    const out = pickStarters(input({ connections: null, recent: ["Research e-bikes commute compare", "Plan Lisbon days stay costs"] }));
    expect(keys(out).some((k) => k === "research" || k === "trip")).toBe(true);
  });

  it("seed rotation is deterministic and changes the order of ties", () => {
    const a = pickStarters(input({ seed: 3 })), b = pickStarters(input({ seed: 3 }));
    expect(a).toEqual(b);
    const all = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].map((seed) => keys(pickStarters(input({ seed }))).join()));
    expect(all.size).toBeGreaterThan(1);
    for (let seed = 0; seed < 20; seed++) {
      const out = pickStarters(input({ seed }));
      expect(out).toHaveLength(4);
      expect(out.filter((s) => s.action === "attach").length).toBeLessThanOrEqual(1);
      expect(keys(out).some((k) => k === "research" || k === "trip")).toBe(true);
      assertInvariant(out, fresh());
    }
  });

  it("model starters come first; one that uses an unconnected app is dropped", () => {
    const model: Starter[] = [
      { key: "m:1", icon: "globe", action: "send", label: "Weekend in Porto", text: "Plan a rainy weekend in Porto with museums and food" },
      { key: "m:2", icon: "inbox", action: "send", label: "Inbox zero", text: "Sort my unread email into reply, read later and archive", uses: "google" },
    ];
    const out = pickStarters(input(), model);
    expect(out[0]!.key).toBe("m:1");
    expect(keys(out)).not.toContain("m:2");
    expect(out).toHaveLength(4);
    assertInvariant(out, fresh());
  });
});

describe("nearDuplicate", () => {
  it("matches overlapping topics, not unrelated ones", () => {
    expect(nearDuplicate("Research e-bikes for my commute", "Research e-bikes for my commute and compare the top three")).toBe(true);
    expect(nearDuplicate("Plan", "Plan five easy weeknight dinners")).toBe(false);
    expect(nearDuplicate("Tax return questions", "Plan five easy weeknight dinners and a shopping list")).toBe(false);
  });
});

describe("parseModelStarters", () => {
  const good = (title: string, prompt: string, extra: Record<string, unknown> = {}) => ({ title, prompt, icon: "globe", uses: null, ...extra });
  it("accepts fenced JSON (array or {starters}) and caps at 3", () => {
    const items = [
      good("Porto weekend", "Plan a rainy weekend in Porto with museums, food and a day trip"),
      good("Garden plan", "Make a planting calendar for a small balcony herb garden this autumn"),
      good("Learn Spanish", "Make me a four week plan to learn basic Spanish for travel"),
      good("Fix my CV", "Rewrite my CV summary to sound confident and specific for a design role"),
    ];
    const out = parseModelStarters("Sure!\n```json\n" + JSON.stringify(items) + "\n```", [], []);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ label: "Porto weekend", action: "send", icon: "globe" });
    expect(out[0]!.key).toMatch(/^m:[0-9a-f]{8}$/);
    expect(parseModelStarters(JSON.stringify({ starters: items.slice(0, 2) }), [], [])).toHaveLength(2);
  });
  it("drops unconnected uses, too-long or [-prefixed prompts; unknown icon → search", () => {
    const items = [
      good("Inbox", "Sort my unread email into reply, read later and archive piles", { uses: "google" }),
      good("Slack catch-up", "Summarize what I missed in Slack today and draft replies", { uses: "slack" }),
      good("Long one", "x".repeat(181)),
      good("Control", "[connect google] then summarize my inbox for me please now"),
      good("Odd icon", "Plan five easy weeknight dinners with a shopping list", { icon: "rocket" }),
      good("x", "A title that is far too short for the starter title rule"),
    ];
    const out = parseModelStarters(JSON.stringify(items), ["slack"], []);
    expect(out.map((s) => s.label)).toEqual(["Slack catch-up", "Odd icon"]);
    expect(out[0]!.uses).toBe("slack");
    expect(out[1]!.icon).toBe("search");
  });
  it("strips control and bidi characters, drops recent near-duplicates, never throws", () => {
    const out = parseModelStarters(JSON.stringify([
      good("Plan‮ meals", "Plan five easy weeknight\ndinners​ and a shopping list"),
      good("Bikes", "Research e-bikes for my commute and compare the top three"),
    ]), [], ["E-bikes for my commute"]);
    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe("Plan meals");
    expect(out[0]!.text).toBe("Plan five easy weeknight dinners and a shopping list");
    expect(parseModelStarters("not json", [], [])).toEqual([]);
    expect(parseModelStarters("{\"nope\": 1}", [], [])).toEqual([]);
  });
});

describe("afterConnect", () => {
  const base = { conn: { state: "connected" }, startedAt: 1_000, now: 2_000, stillEmpty: true, sent: false };
  it("sends once connected while the chat is still empty", () => {
    expect(afterConnect(base)).toBe("send");
    expect(afterConnect({ ...base, conn: { state: "connecting" } })).toBe("wait");
    expect(afterConnect({ ...base, conn: undefined })).toBe("wait");
    expect(afterConnect({ ...base, conn: { state: "connected", needsReconnect: true } })).toBe("wait");
  });
  it("drops at 15 minutes, when the chat has content, or once sent", () => {
    expect(afterConnect({ ...base, now: base.startedAt + CONNECT_PENDING_MS - 1 })).toBe("send");
    expect(afterConnect({ ...base, now: base.startedAt + CONNECT_PENDING_MS })).toBe("drop");
    expect(afterConnect({ ...base, stillEmpty: false })).toBe("drop");
    expect(afterConnect({ ...base, sent: true })).toBe("drop");
  });
});

describe("Settings.onboarding", () => {
  it("defaults for old rows and stays absent from a partial patch", () => {
    const { onboarding: _drop, ...old } = DEFAULT_SETTINGS;
    expect(Settings.parse(old).onboarding).toEqual({ seenAt: null, interests: [] });
    expect("onboarding" in partialPatch(Settings).strict().parse({ bestOfTwo: true })).toBe(false);
    expect(partialPatch(Settings).strict().safeParse({ onboarding: { seenAt: null, interests: ["pets"] } }).success).toBe(false);
  });
});
