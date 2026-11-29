import { describe, expect, it } from "vitest";
import { createCloseGuard } from "./sheet-guard";

describe("createCloseGuard (QA-079 double-click Create)", () => {
  it("blocks grid creates right after the drawer closes, then lets them through", () => {
    let t = 1_000_000;
    const g = createCloseGuard(600, () => t);
    expect(g.blocked()).toBe(false);
    g.closed();
    t += 120; // second click of a double click
    expect(g.blocked()).toBe(true);
    t += 600;
    expect(g.blocked()).toBe(false);
  });
});
