import { describe, expect, it } from "vitest";
import { foldCards, uiActionText, validateCard, type UiCard } from "@hermes/protocol";
import { scenarioFor, type Seg } from "./scenarios";

const calls = (segs: Seg[]) => segs.flatMap((s, i) => ("tool" in s ? [{ id: `t${i}`, name: s.tool, args: s.args, result: { json: s.result } }] : []));

describe("live card scenarios (mock agent)", () => {
  it("updates the progress card in place to its final state", () => {
    const cards = [...foldCards(calls(scenarioFor("organize my downloads")!.segs)).values()];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.spec.done).toBe(true);
    expect(cards[0]!.updates).toHaveLength(5);
  });
  it("answers a Resolve click with the next version of the same card", () => {
    const show = scenarioFor("merge feature into main")!.segs.find((s) => "tool" in s && s.tool === "ui_show") as { result: { card_id: string } };
    const reply = scenarioFor(uiActionText({ card_id: show.result.card_id, version: 1, action_id: "resolve", label: "Resolve", values: {} }))!;
    const up = reply.segs.find((s) => "tool" in s && s.tool === "ui_update") as { result: { card_id: string; version: number; spec: UiCard } };
    expect(up.result.card_id).toBe(show.result.card_id);
    expect(up.result.version).toBe(2);
    expect(validateCard(up.result.spec)).toEqual([]);
  });
});
