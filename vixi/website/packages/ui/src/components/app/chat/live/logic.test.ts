import { describe, expect, it } from "vitest";
import { cardIndex, foldCards, uiActionText, validateCard, type ConnectAsk } from "@hermes/protocol";
import { allFixtures, mergeCard, showCall } from "./fixtures";
import { actionValues, chipFor, graphLayout, hunkPick, mergeValues, resolvedCount, resolvedLines, withCards } from "./logic";

describe("live card fixtures", () => {
  it("are all valid vixi-ui/1 specs", () => {
    for (const f of allFixtures()) expect(validateCard(f.spec), f.name).toEqual([]);
  });
});

describe("withCards", () => {
  const call = (id: string, name: string) => ({ id, name });
  it("puts a card where its ui_show call was and drops ui_* rows", () => {
    const parts = [
      { kind: "text" as const, text: "Here.", key: "x0" },
      { kind: "tools" as const, calls: [call("t1", "terminal"), call("t2", "ui_show"), call("t3", "ui_update"), call("t4", "read_file"), call("t5", "ui_show")], key: "gt1" },
    ];
    const out = withCards(parts, new Map([["t2", {}]]));
    expect(out.map((p) => (p.kind === "tools" ? p.calls.map((c) => c.id).join(",") : p.kind === "card" ? `card:${p.callId}` : "text"))).toEqual(["text", "t1", "card:t2", "t4"]);
  });
});

describe("withCards connect", () => {
  const call = (id: string, name: string) => ({ id, name });
  const asks: Record<string, ConnectAsk> = { t1: { id: "google", name: "Google", need: "connect" }, t3: { id: "google", name: "Google", need: "connect" }, t4: { id: "slack", name: "Slack", need: "permission" } };
  const label = (p: ReturnType<typeof withCards<{ id: string; name: string }>>[number]) =>
    p.kind === "tools" ? p.calls.map((c) => c.id).join(",") : p.kind === "connect" ? `connect:${p.ask.id}@${p.callId}` : p.kind === "card" ? `card:${p.callId}` : "text";
  it("puts a Connect card right after the group of the call that asked, once per app per turn", () => {
    const parts = [
      { kind: "tools" as const, calls: [call("t1", "connected_api"), call("t2", "terminal")], key: "g1" },
      { kind: "text" as const, text: "Hm.", key: "x1" },
      { kind: "tools" as const, calls: [call("t3", "connectors"), call("t4", "connected_api")], key: "g2" },
    ];
    const out = withCards(parts, new Map(), (c) => asks[c.id] ?? null);
    expect(out.map(label)).toEqual(["t1,t2", "connect:google@t1", "text", "t3,t4", "connect:slack@t4"]);
  });
  it("follows the split group when a ui card sits in the same group", () => {
    const parts = [{ kind: "tools" as const, calls: [call("t1", "connected_api"), call("t2", "ui_show"), call("t5", "read_file")], key: "g1" }];
    const out = withCards(parts, new Map([["t2", {}]]), (c) => asks[c.id] ?? null);
    expect(out.map(label)).toEqual(["t1", "connect:google@t1", "card:t2", "t5"]);
  });
});

describe("values", () => {
  it("merges local edits over the card's values, per hunk for diffs", () => {
    expect(mergeValues({ auth: { h1: "ours" }, day: "mon" }, { auth: { h2: "both" }, day: "fri" })).toEqual({ auth: { h1: "ours", h2: "both" }, day: "fri" });
  });
  it("builds the values of a click (defaults + edits + the picked option)", () => {
    const spec = mergeCard("resolved");
    const v = actionValues(spec, { session: { s1: { choice: "edit", lines: ["const TTL = 30 * 60;"] } } });
    expect(v).toEqual({ auth: { h1: "both", h2: "theirs" }, session: { s1: { choice: "edit", lines: ["const TTL = 30 * 60;"] } } });
    expect(actionValues(spec, {}, { pick: "x" }).pick).toBe("x");
  });
});

describe("chipFor", () => {
  it("turns a click line into chip text and leaves other messages alone", () => {
    const spec = allFixtures().find((f) => f.name === "compare")!.spec;
    const cards = foldCards([showCall("t1", "c_1", spec)]);
    const line = uiActionText({ card_id: "c_1", version: 1, action_id: "choose", label: "Choose", values: { pick: "mba" } });
    expect(chipFor(line, cards)).toBe("MacBook Air 15\" M4");
    expect(chipFor("what's the capital of Portugal", cards)).toBeNull();
    expect(cardIndex(cards).byCall.has("t1")).toBe(true);
  });
});

describe("diff picks", () => {
  const h = { id: "h1", ours: ["a"], theirs: ["b", "c"] };
  it("tints resolved lines by origin", () => {
    expect(resolvedLines(h, "both")).toEqual([{ text: "a", origin: "ours" }, { text: "b", origin: "theirs" }, { text: "c", origin: "theirs" }]);
    expect(resolvedLines(h, { choice: "edit", lines: ["x"] })).toEqual([{ text: "x", origin: "edit" }]);
    expect(resolvedLines(h, undefined)).toBeNull();
  });
  it("prefers the local pick over the spec's and counts resolved hunks", () => {
    expect(hunkPick({ ...h, choice: "ours" }, "theirs")).toBe("theirs");
    expect(hunkPick({ ...h, choice: "edit", lines: ["z"] }, undefined)).toEqual({ choice: "edit", lines: ["z"] });
    expect(resolvedCount([h, { ...h, id: "h2" }], { h2: "both" })).toBe(1);
  });
});

describe("graphLayout", () => {
  it("bends only edges that change lane and dashes the pending merge", () => {
    const node = mergeCard("conflict").body[0]!;
    const g = graphLayout(node.type === "commit_graph" ? node.commits : []);
    const curved = g.edges.filter((e) => e.curve).map((e) => `${e.from}>${e.to}`);
    expect(curved).toEqual(["a1f3c2e>b7d9e01", "d0e81b3>merge"]);
    expect(g.edges.filter((e) => e.pending).map((e) => e.from)).toEqual(["e5c7a10", "d0e81b3"]);
    expect(g.cols).toBe(6);
  });
});
