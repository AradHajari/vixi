import { Lexer } from "marked";
import { describe, expect, it } from "vitest";
import { cardOwners } from "@/lib/mdprep";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ID2 = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const lex = (md: string) => new Lexer({ gfm: true, breaks: true }).lex(md);

describe("cardOwners", () => {
  it("gives a sentence's study link a card after its paragraph", () => {
    const toks = lex(`Your notes are ready: [Bio notes](tavix-notes:${ID}). Study them.\n\nNext.`);
    const owners = cardOwners(toks);
    expect([...owners.keys()]).toEqual([0]);
    expect(owners.get(0)).toEqual([{ kind: "notes", id: ID, label: "Bio notes" }]);
  });
  it("puts a tight list's cards after the whole list, in order", () => {
    const toks = lex(`- Notes: [Bio](tavix-notes:${ID})\n- Quiz: [Q](tavix-quiz:${ID2})\n\nDone.`);
    expect(toks[0]!.type).toBe("list");
    expect(cardOwners(toks).get(0)?.map((c) => c.kind)).toEqual(["notes", "quiz"]);
  });
  it("shows one card per object (first block owns it)", () => {
    const toks = lex(`See [the quiz](tavix-quiz:${ID}).\n\n[Quiz](tavix-quiz:${ID})\n\nAnd [again](tavix-quiz:${ID}).`);
    const owners = cardOwners(toks);
    expect([...owners.values()].flat()).toHaveLength(1);
    expect(owners.get(0)).toHaveLength(1);
  });
  it("skips code blocks, inline code and unknown kinds", () => {
    expect(cardOwners(lex("```\n[a](tavix-quiz:" + ID + ")\n```")).size).toBe(0);
    expect(cardOwners(lex("Type `[a](tavix-quiz:" + ID + ")` to link.")).size).toBe(0);
    expect(cardOwners(lex(`[x](tavix-nope:${ID})`)).size).toBe(0);
  });
});
