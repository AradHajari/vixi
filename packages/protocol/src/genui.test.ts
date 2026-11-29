import { describe, expect, it } from "vitest";
import V from "../genui.vectors.json" with { type: "json" };
import { applyPatch, cardActions, cardText, defaultValues, foldCards, formErrors, matchReply, nodeText, parseUiAction, uiActionText, uiChildren, validateCard, walkNodes, type UiCard } from "./genui.ts";

const byName = Object.fromEntries(V.valid.map((v) => [v.name, v.spec as unknown as UiCard]));

describe("vixi-ui/1 vectors", () => {
  for (const v of V.valid) it(`valid: ${v.name}`, () => expect(validateCard(v.spec)).toEqual([]));
  for (const v of V.invalid) it(`invalid: ${v.name}`, () => expect(validateCard(v.spec).map((e) => e.code)).toContain(v.code));
  for (const v of V.patch) it(`patch: ${v.name}`, () => {
    const r = applyPatch(v.spec as unknown as UiCard, v.ops);
    expect(r.errors).toEqual([]); expect(r.spec).toEqual(v.expect);
  });
  for (const v of V.text) it(`text: ${v.name}`, () => {
    const r = cardText(byName[v.spec_ref]!);
    expect(r.text).toBe(v.text); expect(r.options).toEqual(v.options);
  });
  for (const v of V.action_text) it(`action text: ${v.msg.action_id}`, () => {
    expect(uiActionText(v.msg)).toBe(v.text);
    expect(parseUiAction(v.text)).toEqual({ type: "ui_action", ...v.msg });
  });
});

describe("reducer", () => {
  it("folds show + updates into the latest version, results win", () => {
    const spec = byName.merge!;
    const cards = foldCards([
      { id: "t1", name: "ui_show", args: { spec }, result: { json: { ok: true, card_id: "c1", version: 1, spec } } },
      { id: "t2", name: "terminal", args: {} },
      { id: "t3", name: "ui_update", args: { card_id: "c1", state: "Resolving" }, result: { json: { ok: true, card_id: "c1", version: 2, spec: { ...spec, state: "Resolving" } } } },
      { id: "t4", name: "ui_update", args: { card_id: "c1", patch: [{ id: "$card", set: { state: "Merged", done: true } }] } },
    ]);
    const c = cards.get("c1")!;
    expect(c.callId).toBe("t1"); expect(c.updates).toEqual(["t3", "t4"]);
    expect(c.spec.state).toBe("Merged"); expect(c.version).toBe(2);
  });
  it("form validation and numbered replies", () => {
    const spec: UiCard = { schema: "vixi-ui/1", title: "Rent", summary: "s", body: [{ type: "form", id: "f", fields: [{ id: "day", label: "Day", kind: "select", required: true, options: [{ id: "mon", label: "Monday" }] }, { id: "amt", label: "Amount", kind: "number", min: 1 }] }] };
    expect(formErrors(spec, {})).toEqual({ day: "required" });
    expect(formErrors(spec, { day: "x", amt: 0 })).toEqual({ day: "option", amt: "min" });
    const { options } = cardText(byName.merge!);
    expect(matchReply("1", options)).toMatchObject({ action_id: "resolve" });
    expect(matchReply("hello", options)).toBeNull();
  });
});

describe("chip", () => {
  it("names the picked option and the diff choices", async () => {
    const { actionChipText } = await import("./genui.ts");
    const merge = byName.merge!;
    expect(actionChipText({ type: "ui_action", card_id: "c", version: 1, action_id: "resolve", label: "Resolve", values: { "auth.ts": { h1: "both" } } }, merge)).toBe("Resolve · auth.ts: Keep both");
    expect(actionChipText({ type: "ui_action", card_id: "c", version: 1, action_id: "choose", label: "Choose", values: { pick: "a" } }, byName.compare!)).toBe("A");
  });
});

describe("newer nodes", () => {
  const inputs = byName.inputs2!;
  const cat = byName.catalogue2!;
  it("walks containers (tabs, accordion, columns) everywhere a section is walked", () => {
    const types: string[] = [];
    walkNodes(cat.body, (n) => types.push(n.type));
    expect(types).toEqual(expect.arrayContaining(["tabs", "table", "grid", "accordion", "text", "columns", "callout", "quote"]));
    expect(uiChildren(cat.body.find((n) => n.type === "tabs")!).length).toBe(2);
    const nested: UiCard = { schema: "vixi-ui/1", title: "t", summary: "s", body: [{ type: "tabs", tabs: [
      { id: "a", label: "A", children: [{ type: "form", id: "f", fields: [{ id: "name", label: "Name", kind: "text", required: true }] }, { type: "buttons", actions: [{ id: "go", label: "Go" }] }] },
      { id: "b", label: "B", children: [{ type: "choice", id: "c", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }], value: "y" }] },
    ] }] };
    expect(validateCard(nested)).toEqual([]);
    expect(cardActions(nested).map((a) => a.id)).toEqual(["go"]);
    expect(defaultValues(nested)).toEqual({ c: "y" });
    expect(formErrors(nested, {})).toEqual({ name: "required" });
  });
  it("sends what the new inputs show and validates them", () => {
    expect(defaultValues(inputs)).toEqual({ later: "x1", need: ["wifi"], stars: 4, clean: 7.5, guests: 1, again: "yes", liked: ["view", "staff"] });
    // slot (no action of its own... it has one) is not required; `later` already has a value.
    expect(formErrors(inputs, defaultValues(inputs))).toEqual({});
    expect(formErrors(inputs, { ...defaultValues(inputs), stars: undefined, clean: 11, guests: 0, again: "zz", liked: ["nope"] }))
      .toEqual({ stars: "required", clean: "max", guests: "min", again: "option", liked: "option" });
    expect(formErrors(inputs, { ...defaultValues(inputs), stars: 6, liked: [] })).toEqual({ stars: "max" });
    const pick: UiCard = { schema: "vixi-ui/1", title: "t", summary: "s", body: [{ type: "calendar_slots", id: "when", slots: [{ id: "a", day: "Mon", time: "9:00" }] }], actions: [{ id: "book", label: "Book", style: "primary" }] };
    expect(formErrors(pick, {})).toEqual({ when: "required" });
    expect(formErrors(pick, { when: "a" })).toEqual({});
  });
  it("numbers a time slot like an option and names it on the chip", async () => {
    const { actionChipText } = await import("./genui.ts");
    const { options } = cardText(inputs);
    expect(matchReply("2", options)).toMatchObject({ action_id: "book", values: { slot: "t2" } });
    expect(actionChipText({ type: "ui_action", card_id: "c", version: 1, action_id: "book", label: "Book", values: { slot: "t2" } }, inputs)).toBe("Wed 19 Mar 13:00");
  });
  it("gives one node as text (the stand-in where a renderer does not draw it)", () => {
    expect(nodeText({ type: "stat", items: [{ label: "Revenue", value: "$12", delta: "+8%" }] })).toBe("Revenue: $12 (+8%)");
    expect(nodeText({ type: "divider" })).toBe("");
  });
});
