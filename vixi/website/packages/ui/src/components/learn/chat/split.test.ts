import { describe, expect, it } from "vitest";
import { splitReply } from "./split";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ID2 = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";

describe("splitReply", () => {
  it("lifts stand-alone study links and graph blocks out of the text", () => {
    const md = `I made cards.\n\n[Photosynthesis deck](tavix-deck:${ID})\n\nStudy them.\n\n\`\`\`graph\n{"items":[{"kind":"fn","expr":"x"}]}\n\`\`\`\nDone.`;
    const parts = splitReply(md);
    expect(parts.map((p) => p.type)).toEqual(["md", "edu", "md", "graph", "md"]);
    expect(parts[1]).toEqual({ type: "edu", kind: "deck", id: ID, label: "Photosynthesis deck" });
    expect(parts[3]).toMatchObject({ type: "graph", complete: true });
  });
  it("puts a card after the sentence that mentions a study link, keeping the sentence", () => {
    const md = `Your notes are ready: [Bio notes](tavix-notes:${ID}). Study them.`;
    expect(splitReply(md)).toEqual([
      { type: "md", text: md },
      { type: "edu", kind: "notes", id: ID, label: "Bio notes" },
    ]);
  });
  it("puts every card of a paragraph after it, in mention order", () => {
    const md = `Made [your set](tavix-set:${ID}) and [a quiz](tavix-quiz:${ID2}) from it.\n\nGood luck.`;
    expect(splitReply(md)).toEqual([
      { type: "md", text: `Made [your set](tavix-set:${ID}) and [a quiz](tavix-quiz:${ID2}) from it.` },
      { type: "edu", kind: "set", id: ID, label: "your set" },
      { type: "edu", kind: "quiz", id: ID2, label: "a quiz" },
      { type: "md", text: "Good luck." },
    ]);
  });
  it("shows one card per object: a later stand-alone line of the same id is dropped", () => {
    const md = `See [the quiz](tavix-quiz:${ID}).\n\n[Quiz](tavix-quiz:${ID})\n\nAnd [again](tavix-quiz:${ID}).`;
    const parts = splitReply(md);
    expect(parts.filter((p) => p.type === "edu")).toHaveLength(1);
    expect(parts.map((p) => p.type)).toEqual(["md", "edu", "md"]);
    expect(parts[2]).toMatchObject({ type: "md" });
    expect((parts[2] as { text: string }).text.trim()).toBe(`And [again](tavix-quiz:${ID}).`);
  });
  it("waits for the end of the block while streaming", () => {
    const md = `Your notes: [Bio](tavix-notes:${ID}) are`;
    expect(splitReply(md, { streaming: true }).map((p) => p.type)).toEqual(["md"]);
    expect(splitReply(`${md} ready.\n\n`, { streaming: true }).map((p) => p.type)).toEqual(["md", "edu"]);
    expect(splitReply(md).map((p) => p.type)).toEqual(["md", "edu"]);
  });
  it("never makes cards from code or unknown kinds", () => {
    expect(splitReply("```\n[a](tavix-quiz:" + ID + ")\n```").map((p) => p.type)).toEqual(["md"]);
    expect(splitReply("Type `[a](tavix-quiz:" + ID + ")` to link.").map((p) => p.type)).toEqual(["md"]);
    expect(splitReply(`[x](tavix-nope:${ID})`)).toEqual([{ type: "md", text: `[x](tavix-nope:${ID})` }]);
    expect(splitReply(`See [x](tavix-nope:${ID}) now.`)).toEqual([{ type: "md", text: `See [x](tavix-nope:${ID}) now.` }]);
  });
  it("puts cards after a list, not between its items (tight and loose)", () => {
    const tight = `- Notes: [Bio](tavix-notes:${ID})\n- Quiz: [Q](tavix-quiz:${ID2})\n\nDone.`;
    expect(splitReply(tight).map((p) => p.type)).toEqual(["md", "edu", "edu", "md"]);
    const loose = `1. Notes: [Bio](tavix-notes:${ID})\n\n2. Quiz: [Q](tavix-quiz:${ID2})\n\nDone.`;
    const parts = splitReply(loose);
    expect(parts.map((p) => p.type)).toEqual(["md", "edu", "edu", "md"]);
    expect(parts[0]).toMatchObject({ text: expect.stringContaining("2. Quiz") });
  });
  it("marks a streaming graph incomplete", () => {
    const s = splitReply('Here:\n```graph\n{"items":[');
    expect(s[1]).toMatchObject({ type: "graph", complete: false, parsed: null });
  });
  it("accepts a list bullet before the link and empty label", () => {
    expect(splitReply(`- [](tavix-plan:${ID})`)).toEqual([{ type: "edu", kind: "plan", id: ID, label: "plan" }]);
  });
});
