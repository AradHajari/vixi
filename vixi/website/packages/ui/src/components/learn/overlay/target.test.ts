import { describe, expect, it } from "vitest";
import { formatStudy, inChat, legacyLearnTarget, parseStudy, studyHref } from "./target";

describe("study targets", () => {
  it("parses and formats", () => {
    expect(parseStudy("review")).toEqual({ kind: "review", id: "", sub: null });
    expect(parseStudy("deck:d_1")).toEqual({ kind: "deck", id: "d_1", sub: null });
    expect(parseStudy("set:s1:cards")).toEqual({ kind: "set", id: "s1", sub: "cards" });
    for (const bad of ["", "deck", "deck:", "thing:x", "deck:a b", "deck:x:Y", "deck:x:y:z", null]) expect(parseStudy(bad)).toBeNull();
    expect(formatStudy(parseStudy("plan:p1:calendar")!)).toBe("plan:p1:calendar");
    expect(studyHref("deck:abc")).toBe("/app?study=deck:abc");
  });

  it("maps old /app/learn links", () => {
    const q = (s = "") => new URLSearchParams(s);
    expect(legacyLearnTarget(["decks", "d1"], q())).toBe("deck:d1");
    expect(legacyLearnTarget(["quiz", "q1"], q())).toBe("quiz:q1");
    expect(legacyLearnTarget(["quiz", "q1"], q("mode=test"))).toBe("test:q1");
    expect(legacyLearnTarget(["notes", "n1"], q())).toBe("notes:n1");
    expect(legacyLearnTarget(["plans", "p1"], q())).toBe("plan:p1");
    expect(legacyLearnTarget(["plans", "p1", "calendar"], q())).toBe("plan:p1:calendar");
    expect(legacyLearnTarget(["sets", "s1"], q("tab=cards"))).toBe("set:s1:cards");
    expect(legacyLearnTarget(["review"], q())).toBe("review");
    expect(legacyLearnTarget(["review"], q("deck=d1"))).toBe("deck:d1");
    expect(legacyLearnTarget(["review"], q("set=s1"))).toBe("set:s1:review");
    for (const s of [["classes"], ["classes", "c1"], ["guardian"], ["school"], ["sets"], ["assignments", "a1"], []]) expect(legacyLearnTarget(s, q())).toBeNull();
  });

  it("keeps the open chat", () => {
    expect(inChat("/app?study=deck:a", "s1")).toBe("/app?s=s1&study=deck:a");
    expect(inChat("/app", "s1")).toBe("/app?s=s1");
    expect(inChat("/app?s=s2&q=x", "s1")).toBe("/app?s=s2&q=x");
    expect(inChat("/app/connections", "s1")).toBe("/app/connections");
    expect(inChat("/app?q=x", null)).toBe("/app?q=x");
  });
});
