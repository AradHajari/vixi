import { describe, expect, it, vi } from "vitest";

let resolveGet: (v: unknown) => void = () => {};
vi.mock("./storage", () => ({
  cacheStore: { get: () => new Promise((r) => { resolveGet = r; }), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
}));
vi.mock("react", () => ({ useSyncExternalStore: () => undefined }));

const load = async () => { vi.resetModules(); return (await import("./devicePrefs")).devicePref<boolean>("k", (raw) => raw === true); };

describe("devicePref hydration", () => {
  it("loads the stored value when nothing was set", async () => {
    const p = await load();
    resolveGet(true);
    await p.ready();
    expect(p.get()).toBe(true);
  });
  it("a set() before hydration is not overwritten by the stored value", async () => {
    const p = await load();
    p.set(true);
    resolveGet(false);
    await p.ready();
    expect(p.get()).toBe(true);
  });
  it("reset() before hydration stays default", async () => {
    const p = await load();
    await p.reset();
    resolveGet(true);
    await p.ready();
    expect(p.get()).toBe(false);
  });
});
