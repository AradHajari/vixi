import { describe, expect, it } from "vitest";
import { renameTarget, saveOptimistic } from "./inline-name";

describe("inline rename", () => {
  it("sends nothing for empty, spaces-only or unchanged names, and trims the rest", () => {
    expect(renameTarget("", "Mac")).toBeNull();
    expect(renameTarget("   ", "Mac")).toBeNull();
    expect(renameTarget(" Mac ", "Mac")).toBeNull();
    expect(renameTarget("  Lab Mac ", "Mac")).toBe("Lab Mac");
  });

  it("shows the new name at once and rolls back when the save fails", async () => {
    const shown: Array<string | null> = [];
    expect(await saveOptimistic("Lab Mac", async () => {}, (n) => shown.push(n))).toBe(true);
    expect(shown).toEqual(["Lab Mac"]);
    shown.length = 0;
    expect(await saveOptimistic("Bad‮", async () => { throw new Error("invalid"); }, (n) => shown.push(n))).toBe(false);
    expect(shown).toEqual(["Bad‮", null]);
  });
});
