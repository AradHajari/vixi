import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { exists: true, deleted: 0 };
vi.mock("expo-file-system", () => ({
  Paths: { cache: "/cache" },
  FileMode: {},
  File: class {},
  Directory: class { constructor(..._a: unknown[]) {} get exists() { return state.exists; } delete() { state.deleted++; state.exists = false; } create() {} },
}));
vi.mock("expo-sharing", () => ({}));
vi.mock("./hermes", () => ({ hermes: { fileMeta: async (id: string) => ({ id, name: "a.png" }) } }));

import { fileMeta, wipeFileCache } from "./fileCache";

beforeEach(() => { state.exists = true; state.deleted = 0; });

describe("wipeFileCache (sign-out / forced sign-out / account deletion)", () => {
  it("removes the downloaded-files folder", async () => {
    await wipeFileCache();
    expect(state.deleted).toBe(1);
  });
  it("forgets the in-memory metadata of the previous account and survives a missing folder", async () => {
    const a = fileMeta("x");
    expect(fileMeta("x")).toBe(a);
    state.exists = false;
    await expect(wipeFileCache()).resolves.toBeUndefined();
    expect(fileMeta("x")).not.toBe(a);
    expect(state.deleted).toBe(0);
  });
});
