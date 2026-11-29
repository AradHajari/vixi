import { describe, expect, it } from "vitest";
import { allPaths, cleanPath, daysSince, exportFileName, filterTree, findNode, isWithin, narrowToHits, resetConfirmed, sectionBlocks, skillSections } from "./knowledge-tree-logic";

type N = { path: string; name: string; kind: "branch" | "leaf"; learned: boolean; children: N[] };
const leaf = (path: string, learned = false): N => ({ path, name: path.split("/").pop()!, kind: "leaf", learned, children: [] });
const branch = (path: string, children: N[]): N => ({ path, name: path.split("/").pop()!, kind: "branch", learned: children.some((c) => c.learned), children });

const tree: N[] = [
  branch("productivity", [branch("productivity/email", [leaf("productivity/email/triage"), leaf("productivity/email/weekly-digest", true)]), leaf("productivity/notes")]),
  branch("travel", [leaf("travel/flights")]),
  branch("home", [branch("home/garden", [branch("home/garden/water", [leaf("home/garden/water/schedule", true)])])]),
];

describe("knowledge tree helpers", () => {
  it("finds a node by its path at any depth", () => {
    expect(findNode(tree, "productivity/email/weekly-digest")?.learned).toBe(true);
    expect(findNode(tree, "home/garden/water")?.kind).toBe("branch");
    expect(findNode(tree, "travel/hotels")).toBeNull();
    expect(findNode(tree, null)).toBeNull();
  });

  it("learned filter keeps only learned leaves and their ancestor branches", () => {
    const f = filterTree(tree, (n) => n.kind === "leaf" && n.learned);
    expect(allPaths(f)).toEqual([
      "productivity", "productivity/email", "productivity/email/weekly-digest",
      "home", "home/garden", "home/garden/water", "home/garden/water/schedule",
    ]);
    expect(allPaths(tree)).toContain("travel/flights"); // the original is untouched
  });

  it("lays a branch out as one section and the skills tree as sections of leaves", () => {
    const home = tree[2]!;
    expect(sectionBlocks(home, (n) => n.kind === "leaf").map((b) => [b.node.path, b.crumb])).toEqual([["home", ""], ["home/garden/water/schedule", "garden / water / schedule"]]);
    const s = skillSections(tree);
    expect(s.map((x) => [x.path, x.leaves.length])).toEqual([["productivity", 3], ["travel", 1], ["home", 1]]);
    expect(s[0]!.leaves.map((l) => l.crumb)).toEqual(["email", "email", ""]);
  });

  it("narrows the memory tree to search hits", () => {
    type M = { path: string; name: string; facts: Array<{ text: string }>; count: number; children: M[] };
    const mem: M[] = [
      { path: "people", name: "people", facts: [], count: 3, children: [{ path: "people/dana", name: "dana", facts: [{ text: "partner" }, { text: "vegetarian" }], count: 2, children: [] }, { path: "people/sam", name: "sam", facts: [{ text: "manager" }], count: 1, children: [] }] },
      { path: "home", name: "home", facts: [{ text: "cat" }], count: 1, children: [] },
    ];
    const out = narrowToHits(mem, [{ path: "people/dana", text: "vegetarian" }]);
    expect(allPaths(out)).toEqual(["people", "people/dana"]);
    expect(out[0]!.count).toBe(1);
    expect(out[0]!.children[0]!.facts).toEqual([{ text: "vegetarian" }]);
    expect(narrowToHits(mem, [])).toEqual([]);
  });

  it("counts whole days since a date", () => {
    const now = new Date(2026, 10, 11, 15);
    expect(daysSince("2026-11-11", now)).toBe(0);
    expect(daysSince("2026-11-08", now)).toBe(3);
    expect(daysSince("", now)).toBeNull();
  });

  it("tidies typed paths and guards moves into a node's own subtree", () => {
    expect(cleanPath(" /People/ Dana Smith/ ")).toBe("people/dana-smith");
    expect(cleanPath("//")).toBe("");
    expect(isWithin("people/dana/kids", "people/dana")).toBe(true);
    expect(isWithin("people/danae", "people/dana")).toBe(false);
  });

  it("enables reset only for the confirm word (case and surrounding spaces forgiven)", () => {
    expect(resetConfirmed("RESET")).toBe(true);
    expect(resetConfirmed(" RESET ")).toBe(true);
    expect(resetConfirmed("reset")).toBe(true);
    expect(resetConfirmed("RESE")).toBe(false);
    expect(resetConfirmed("")).toBe(false);
  });

  it("compares against the localized confirm word with the locale's case rules", () => {
    expect(resetConfirmed("リセット", "リセット", "ja")).toBe(true);
    expect(resetConfirmed("RESET", "リセット", "ja")).toBe(false);
    expect(resetConfirmed("löschen", "LÖSCHEN", "de")).toBe(true);
    expect(resetConfirmed("sıfırla", "SIFIRLA", "tr")).toBe(true);
    expect(resetConfirmed("iptal", "İPTAL", "tr")).toBe(true);
    expect(resetConfirmed("x", "", "en")).toBe(false);
  });

  it("names the export file from content-disposition, else by date", () => {
    expect(exportFileName('attachment; filename="vixi-memory-2026-10-29.md"', "md")).toBe("vixi-memory-2026-10-29.md");
    expect(exportFileName(null, "json", new Date("2026-10-29T10:00:00Z"))).toBe("vixi-memory-2026-10-29.json");
  });
});
