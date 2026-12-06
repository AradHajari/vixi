import { describe, expect, it } from "vitest";
import { cardIdsOf } from "./files-tray";

const A = "f_aaaaaaaaaaaaaaaaaaaa", B = "f_bbbbbbbbbbbbbbbbbbbb";
describe("cardIdsOf", () => {
  it("a paragraph of only file links is cards", () => {
    expect([...cardIdsOf(`Done:\n\n[a](hermes-file:${A})\n[b](hermes-file:${B})`)].sort()).toEqual([A, B]);
  });
  it("a link inside a sentence, or an image, is not a card", () => {
    expect([...cardIdsOf(`See [a](hermes-file:${A}) for more.\n\n![b](hermes-file:${B})`)]).toEqual([]);
  });
  it("a page citation is not a card", () => {
    expect([...cardIdsOf(`[x](hermes-file:${A}#page=3) is key`)]).toEqual([]);
  });
});
