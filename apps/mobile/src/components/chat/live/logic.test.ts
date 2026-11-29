import { parseUiAction, uiActionText, validateCard } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { FIXTURES, fixtureTurns } from "./fixtures";
import { coerceValues, commitLayout, diffProgress, hunkPick, isWaiting, liveThread, mergeValues, resolvedLines, segmentedFor, splitCalls, tablePreview, tapActions, withHunk } from "./logic";
import { LIVE_LOCALES, LIVE_STRINGS, lt, pickLocale } from "./strings";
import { connectPathFor } from "../../../lib/connections";

const show = (id: string, cardId: string, spec: unknown, version = 1) => ({ id, name: "ui_show", args: { spec }, result: { json: { ok: true, card_id: cardId, version, spec } } });
const update = (id: string, cardId: string, spec: unknown, version: number) => ({ id, name: "ui_update", args: { card_id: cardId }, result: { json: { ok: true, card_id: cardId, version, spec } } });

describe("live card fixtures", () => {
  it("are all valid vixi-ui/1 specs", () => {
    for (const [name, spec] of Object.entries(FIXTURES)) expect([name, validateCard(spec)]).toEqual([name, []]);
  });
});

describe("thread fold", () => {
  it("shows each card's latest state at its ui_show, hides ui_update calls and failed shows, keeps other tools", () => {
    const v2 = { ...FIXTURES.progress, state: "Done", done: true };
    const turns = [
      { role: "user", text: "organize", steps: [] },
      { role: "assistant", text: "", steps: [{ id: "t1", name: "terminal" }, show("s1", "c1", FIXTURES.progress), { id: "t2", name: "terminal" }] },
      { role: "user", text: uiActionText({ card_id: "c1", version: 1, action_id: "stop", label: "Stop", values: {} }), steps: [] },
      { role: "assistant", text: "", steps: [update("u1", "c1", v2, 2), { id: "bad", name: "ui_show", args: {}, result: { json: { ok: false } } }] },
    ];
    const th = liveThread(turns);
    expect(th.byCall.get("s1")?.version).toBe(2);
    expect(th.byCall.get("s1")?.spec.done).toBe(true);
    expect(th.answered.has("c1:1")).toBe(true);
    const segs = splitCalls(turns[1]!.steps as { id: string; name: string }[], th.byCall);
    expect(segs.map((s) => s.kind)).toEqual(["tools", "card", "tools"]);
    expect(splitCalls(turns[3]!.steps as { id: string; name: string }[], th.byCall)).toEqual([]);
  });
  it("fixtureTurns fold to one card per fixture", () => {
    expect(liveThread(fixtureTurns()).byCall.size).toBe(5);
  });
});

describe("connect cards", () => {
  const ask = (id: string, step: string, need = "connect") => ({ id: step, name: "connected_api", result: { json: { ok: false, connect: { id, name: id, need } } } });
  it("follows the tool group of the call that asked, once per app per turn, and knows the newest card", () => {
    const turns = [
      { role: "user", text: "check my calendar", steps: [] },
      { role: "assistant", text: "", steps: [ask("google", "a1"), { id: "t1", name: "terminal" }, ask("google", "a2"), show("s1", "c1", FIXTURES.progress), ask("slack", "a3", "permission")] },
      { role: "user", text: "[connection google] connected Google", steps: [] },
      { role: "assistant", text: "", steps: [ask("google", "b1")] },
    ];
    const th = liveThread(turns);
    expect([...th.connect.keys()]).toEqual(["a1", "a3", "b1"]);
    expect(th.connect.get("a1")).toMatchObject({ latest: false, turnIsLast: false, laterUserTurn: true });
    expect(th.connect.get("b1")).toMatchObject({ latest: true, turnIsLast: true, laterUserTurn: false });
    expect(th.connect.get("a3")?.ask.need).toBe("permission");
    const segs = splitCalls(turns[1]!.steps as { id: string; name: string }[], th.byCall, th.connect);
    expect(segs.map((g) => (g.kind === "connect" ? `connect:${g.ask.id}` : g.kind))).toEqual(["tools", "connect:google", "card", "tools", "connect:slack"]);
  });
});

describe("connect links", () => {
  it("open the Connections tab with the card highlighted", () => {
    expect(connectPathFor("https://vixi.example/app/connections?connect=google")).toBe("/(tabs)/connections?focus=google");
    expect(connectPathFor("tavix://connections?connect=duffel")).toBe("/(tabs)/connections?focus=duffel");
    expect(connectPathFor("https://vixi.example/app/connections?x=1&connect=slack#a")).toBe("/(tabs)/connections?focus=slack");
    expect(connectPathFor("https://vixi.example/app/connections")).toBeNull();
    expect(connectPathFor("https://vixi.example/app/work?connect=google")).toBeNull();
  });
});

describe("actions", () => {
  it("waits after a press until the version moves or the run ends", () => {
    const base = { cardId: "c1", version: 1, answered: new Set<string>(), sentVersion: null, sentAt: 0, streaming: false, now: 10_000 };
    expect(isWaiting(base)).toBe(false);
    expect(isWaiting({ ...base, answered: new Set(["c1:1"]), streaming: true })).toBe(true);
    expect(isWaiting({ ...base, answered: new Set(["c1:1"]) })).toBe(false); // run ended without an update
    expect(isWaiting({ ...base, sentVersion: 1, sentAt: 9_000 })).toBe(true); // local grace before the stream starts
    expect(isWaiting({ ...base, version: 2, answered: new Set(["c1:1"]), streaming: true })).toBe(false);
  });
  it("tap-to-send nodes keep their action out of the footer; segmented only for 2-3 short options", () => {
    expect([...tapActions(FIXTURES.compare)]).toEqual(["choose"]);
    expect(segmentedFor({ options: [{ label: "Yes" }, { label: "No" }] })).toBe(true);
    expect(segmentedFor({ multi: true, options: [{ label: "Yes" }, { label: "No" }] })).toBe(false);
    expect(segmentedFor({ options: [1, 2, 3, 4].map((n) => ({ label: `${n}` })) })).toBe(false);
  });
  it("merges edits over defaults, coerces numbers and round-trips the action line", () => {
    const v = coerceValues(FIXTURES.form, mergeValues(FIXTURES.form, { amount: "1800", note: " pay Sam " }));
    expect(v).toMatchObject({ day: "fri", time: "09:00", amount: 1800, note: "pay Sam", push: true });
    const line = uiActionText({ card_id: "c_form", version: 3, action_id: "create", label: "Create reminder", values: v });
    expect(parseUiAction(line)).toMatchObject({ card_id: "c_form", version: 3, action_id: "create", values: { amount: 1800 } });
  });
});

describe("diff", () => {
  const d = FIXTURES.merge.body.find((n) => n.type === "diff" && n.id === "auth.ts") as Extract<(typeof FIXTURES.merge.body)[number], { type: "diff" }>;
  it("tracks picks per hunk and tints resolved lines by origin", () => {
    let vals: Record<string, unknown> = {};
    expect(diffProgress(d, vals)).toEqual({ done: 0, total: 2 });
    vals = withHunk(vals, d.id, "h1", "both");
    vals = withHunk(vals, d.id, "h2", { choice: "edit", lines: ["  if (expired(t)) return refresh(t);", "  log(t);"] });
    expect(diffProgress(d, vals)).toEqual({ done: 2, total: 2 });
    expect(resolvedLines(d.hunks[0]!, hunkPick(vals, d.id, d.hunks[0]!)!).map((l) => l.origin)).toEqual(["ours", "theirs"]);
    expect(resolvedLines(d.hunks[1]!, hunkPick(vals, d.id, d.hunks[1]!)!).map((l) => l.origin)).toEqual(["ours", "edit"]);
  });
});

describe("commit graph", () => {
  it("lays out lanes with curves only at forks and merges, pending edges dashed", () => {
    const cg = FIXTURES.merge.body[0] as Extract<(typeof FIXTURES.merge.body)[number], { type: "commit_graph" }>;
    const g = commitLayout(cg.commits, { rowH: 28, laneW: 14, pad: 9 });
    expect(g.lanes).toBe(2);
    expect(g.height).toBe(28 * 6);
    const curves = g.edges.filter((e) => e.d.includes("C"));
    expect(curves.length).toBe(2); // the fork off a1b2c3d and the merge of main
    expect(g.edges.filter((e) => e.dashed).length).toBe(2); // both edges into the pending merge
    expect(g.dots.find((x) => x.id === "merge")?.pending).toBe(true);
  });
});

describe("table + strings", () => {
  it("previews 3 columns x 5 rows and flags overflow", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ["a", "b", "c", "d"].map((c) => `${c}${i}`));
    expect(tablePreview(["A", "B", "C", "D"], rows)).toMatchObject({ cols: 3, overflow: true });
    expect(tablePreview(["A"], [["x"]]).overflow).toBe(false);
  });
  it("has every string in all 23 locales and picks the right one", () => {
    expect(LIVE_LOCALES.length).toBe(23);
    const keys = Object.keys(LIVE_STRINGS.en);
    for (const l of LIVE_LOCALES) {
      const missing = keys.filter((k) => !(LIVE_STRINGS[l] as Record<string, string>)[k]);
      expect([l, missing]).toEqual([l, []]);
    }
    expect(pickLocale("pt-PT")).toBe("pt-BR");
    expect(pickLocale("zh-Hant-HK")).toBe("zh-TW");
    expect(pickLocale("fr-CA")).toBe("fr");
    expect(pickLocale("nb-NO")).toBe("en");
    expect(lt("resolvedOf", { done: 1, total: 2 }, "de")).toBe("1 von 2 gelöst");
    expect(lt("min", { n: 3 }, "ja")).toBe("3以上");
  });
});
