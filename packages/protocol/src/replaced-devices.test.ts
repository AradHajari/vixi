import { describe, expect, it } from "vitest";
import { deviceBaseName, replacedBy, type ReplaceableDevice } from "./replaced-devices.ts";

const b = (id: string, name: string, createdAt: string, over: Partial<ReplaceableDevice> = {}): ReplaceableDevice => ({ id, name, platform: "browser", os: "chrome", createdAt, revokedAt: null, ...over });
const offline = (...on: string[]) => (id: string) => on.includes(id);

describe("deviceBaseName", () => {
  it("drops control's numeric suffix and case", () => {
    expect(deviceBaseName("Chrome on Mac 3")).toBe("chrome on mac");
    expect(deviceBaseName(" Chrome on Mac ")).toBe("chrome on mac");
    expect(deviceBaseName("MacBook Pro 14")).toBe("macbook pro");
    expect(deviceBaseName("Mac 2024 Studio")).toBe("mac 2024 studio");
  });
});

describe("replacedBy", () => {
  const five = [b("1", "Chrome on Mac", "2026-11-01"), b("2", "Chrome on Mac 2", "2026-11-05"), b("3", "Chrome on Mac 3", "2026-11-10"), b("4", "Chrome on Mac 4", "2026-11-15"), b("5", "Chrome on Mac 5", "2026-11-22")];
  it("folds every older offline Chrome under the newest one", () => {
    const r = replacedBy(five, offline("5"));
    expect([...r.entries()].sort()).toEqual([["1", "5"], ["2", "5"], ["3", "5"], ["4", "5"]]);
  });
  it("the newest is never replaced, even when it is offline too", () => {
    const r = replacedBy(five, () => false);
    expect(r.has("5")).toBe(false);
    expect(r.get("1")).toBe("5");
  });
  it("an older one that is online is not replaced", () => {
    expect(replacedBy(five, offline("5", "3")).has("3")).toBe(false);
  });
  it("unknown presence hides nothing", () => {
    expect(replacedBy(five, () => undefined).size).toBe(0);
  });
  it("a different os, base name, platform or a signed-out one does not count", () => {
    const list = [b("a", "Chrome on Mac", "2026-11-01"), b("b", "Safari on Mac", "2026-11-02", { os: "safari" }), b("c", "Chrome on Mac 2", "2026-11-03", { os: "edge" }),
      b("d", "Chrome on Windows", "2026-11-04"), b("e", "Chrome on Mac", "2026-11-05", { platform: "node" }), b("f", "Chrome on Mac 2", "2026-11-06", { revokedAt: "2026-11-07" })];
    expect(replacedBy(list, () => false).size).toBe(0);
  });
  it("only browser devices are ever replaced", () => {
    const list = [b("n1", "Studio", "2026-11-01", { platform: "node", os: "macos" }), b("n2", "Studio 2", "2026-11-02", { platform: "node", os: "macos" })];
    expect(replacedBy(list, () => false).size).toBe(0);
  });
  it("accepts Date rows from the database", () => {
    const r = replacedBy([b("x", "Chrome on Mac", new Date("2026-11-01") as unknown as string), b("y", "Chrome on Mac 2", new Date("2026-11-02") as unknown as string)], offline("y"));
    expect(r.get("x")).toBe("y");
  });
});
