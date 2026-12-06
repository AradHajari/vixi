import { describe, expect, it } from "vitest";
import { prefetcher } from "./chat-prefetch";

describe("chat open prefetch", () => {
  it("reads a chat once while fresh, hands the read over once, and reads again once it is old", async () => {
    let t = 0;
    const reads: string[] = [];
    const pf = prefetcher(async (id: string) => { reads.push(id); return `rows of ${id}`; }, () => t, 4000);
    pf.start("a"); pf.start("a");
    expect(reads).toEqual(["a"]);
    expect(await pf.take("a")).toBe("rows of a");
    expect(pf.take("a")).toBeNull();   // handed over once
    pf.start("a"); t = 5000;
    expect(pf.take("a")).toBeNull();   // too old: the open reads itself
    pf.start("a");
    expect(reads).toEqual(["a", "a", "a"]);
  });
  it("never hands over a failed read, and drop() forgets one", async () => {
    const pf = prefetcher((id: string) => (id === "bad" ? Promise.reject(new Error("x")) : Promise.resolve(id)));
    pf.start("bad");
    await new Promise((r) => setTimeout(r, 0));
    expect(pf.take("bad")).toBeNull();
    pf.start("ok"); pf.drop("ok");
    expect(pf.take("ok")).toBeNull();
  });
});
