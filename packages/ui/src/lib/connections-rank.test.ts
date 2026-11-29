import { describe, expect, it } from "vitest";
import { connectedCountOf, connectionRank } from "./connections-rank";

describe("Connections header count (QA #20)", () => {
  it("counts what the Connected group lists: computers and Chrome plus seven connected apps is 8", () => {
    const list = [
      { id: "computers", state: "needs_attention" }, ...Array.from({ length: 7 }, (_, i) => ({ id: `app${i}`, state: "connected" })),
      { id: "gmail", state: "available" }, { id: "soon", state: "connected", unconfigured: true },
    ] as Array<{ id: string; state: string; unconfigured?: boolean }>;
    const un = (c: { unconfigured?: boolean }) => !!c.unconfigured;
    expect(connectedCountOf(list as never[], un as never)).toBe(8);
    expect(list.filter((c) => connectionRank(c as never, un(c)) === 0)).toHaveLength(8);
  });
});
