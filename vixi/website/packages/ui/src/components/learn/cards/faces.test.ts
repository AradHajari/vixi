import { describe, expect, it } from "vitest";
import { clozeFaces } from "./cloze";

describe("cloze cards", () => {
  it("hides the cloze on the front and bolds it on the back", () => {
    expect(clozeFaces("{{c1::Mitochondria}} make {{c2::ATP::energy}}")).toEqual({ front: "[…] make […]", back: "**Mitochondria** make **ATP**" });
    expect(clozeFaces("plain")).toBeNull();
  });
});
