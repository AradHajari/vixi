import { describe, expect, it } from "vitest";
import { archiveKey, archiveReason, cleanPath, exportFileName, factMarks, factOrigin, filterTree, findNode, moveTargets, pathFromParam, resetConfirmed } from "./knows";

const tree = [
  { path: "people", name: "people", learned: false, children: [
    { path: "people/dana", name: "dana", learned: true, children: [] },
    { path: "people/sam", name: "sam", learned: false, children: [] },
  ] },
  { path: "work", name: "work", learned: false, children: [] },
];

describe("memory v2 marks and archive", () => {
  it("marks private and temporary facts, nothing for ordinary or old-server facts", () => {
    expect(factMarks({})).toEqual({ private: false, temporary: null, past: false });
    expect(factMarks({ tier: "long", sensitivity: "personal", until: "" })).toEqual({ private: false, temporary: null, past: false });
    expect(factMarks({ tier: "long", sensitivity: "sensitive" }).private).toBe(true);
    expect(factMarks({ tier: "short", until: "" }, "2026-11-11").temporary).toBe("Temporary");
    expect(factMarks({ tier: "short", until: "2026-11-20" }, "2026-11-11")).toEqual({ private: false, temporary: "Temporary · until 2026-11-20", past: false });
    expect(factMarks({ tier: "short", until: "2026-11-11" }, "2026-11-11").past).toBe(false);
    expect(factMarks({ tier: "short", until: "2026-11-01" }, "2026-11-11")).toEqual({ private: false, temporary: "Temporary · was for 2026-11-01", past: true });
    expect(factMarks({ tier: "short", expired: true }, "2026-11-11").past).toBe(true);
  });
  it("words the archive reasons and picks the restore key", () => {
    expect(archiveReason({ why: "expired" })).toBe("No longer current");
    expect(archiveReason({ why: "replaced", replaced_by: "Lives in Toronto" })).toBe("Replaced by: Lives in Toronto");
    expect(archiveReason({ why: "merged", replaced_by: "Likes tea" })).toBe("Merged into: Likes tea");
    expect(archiveReason({ why: "replaced" })).toBe("Replaced by a newer fact");
    expect(archiveReason({ why: "project" })).toBe("From a finished project");
    expect(archiveReason({ why: "" })).toBe("");
    expect(archiveKey({ id: "ab12cd34", text: "x" })).toBe("ab12cd34");
    expect(archiveKey({ id: "", text: "Lives in Ottawa" })).toBe("Lives in Ottawa");
  });
});

describe("knows helpers", () => {
  it("finds nested nodes and filters keeping ancestors", () => {
    expect(findNode(tree, "people/sam")?.name).toBe("sam");
    expect(findNode(tree, "nope")).toBeNull();
    const kept = filterTree(tree, (n) => n.learned);
    expect(kept.map((n) => n.path)).toEqual(["people"]);
    expect(kept[0]!.children.map((n) => n.path)).toEqual(["people/dana"]);
  });
  it("cleans paths, route params and reset confirm", () => {
    expect(cleanPath(" People / Dana Smith/ ")).toBe("people/dana-smith");
    expect(pathFromParam(["people", "dana%20x"])).toBe("people/dana x");
    expect(pathFromParam("a/b")).toBe("a/b");
    expect(resetConfirmed(" RESET ")).toBe(true);
    expect(resetConfirmed("reset")).toBe(false);
  });
  it("move targets exclude own subtree", () => {
    const paths = ["people", "people/dana", "people/dana/kids", "work"];
    expect(moveTargets(paths, "people/dana", "node")).toEqual(["people", "work"]);
    expect(moveTargets(paths, "people/dana", "merge")).toEqual(["work"]);
    expect(moveTargets(paths, "people/dana", "fact")).toEqual(["people", "people/dana/kids", "work"]);
  });
  it("labels fact origins and export names", () => {
    expect(factOrigin({ source: "user" })).toBe("Added by you");
    expect(factOrigin({ source: "s_123" })).toBe("Learned in a chat");
    expect(exportFileName('attachment; filename="vixi-memory-2026-10-29.md"', "md")).toBe("vixi-memory-2026-10-29.md");
    expect(exportFileName(null, "json", new Date("2026-01-02T00:00:00Z"))).toBe("vixi-memory-2026-01-02.json");
  });
});
