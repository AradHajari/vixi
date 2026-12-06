import { describe, expect, it } from "vitest";
import { pushToast } from "./toast-stack";

type T = { id: number; key?: string };
describe("pushToast (UX-MONEY-7)", () => {
  it("replaces a toast with the same key in place and does not grow the stack", () => {
    let l: T[] = [{ id: 1 }, { id: 2, key: "billing" }];
    l = pushToast(l, { id: 3, key: "billing" });
    expect(l).toEqual([{ id: 1 }, { id: 3, key: "billing" }]);
  });
  it("keeps at most 3 toasts when no key matches", () => {
    let l: T[] = [];
    for (let i = 1; i <= 5; i++) l = pushToast(l, { id: i });
    expect(l.map((x) => x.id)).toEqual([3, 4, 5]);
  });
  it("a keyed toast with no match stacks like any other", () => {
    expect(pushToast([{ id: 1 }, { id: 2 }, { id: 3 }] as T[], { id: 4, key: "x" }).map((x) => x.id)).toEqual([2, 3, 4]);
  });
  it("a toast without a key never replaces a keyed one", () => {
    expect(pushToast([{ id: 1, key: "billing" }] as T[], { id: 2 }).map((x) => x.id)).toEqual([1, 2]);
  });
});
