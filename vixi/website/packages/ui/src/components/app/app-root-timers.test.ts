// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastStore } from "./app-root";

describe("ToastStore timer lifecycle & external subscription (FE-003 + FE-005)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears all pending timers on dispose so no stale callbacks fire after unmount", () => {
    const store = new ToastStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.push("Saved", "success", { ms: 4000 });
    expect(store.getSnapshot()).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);

    store.dispose();
    expect(store.getSnapshot()).toHaveLength(0);
    listener.mockClear();

    vi.advanceTimersByTime(10_000);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toHaveLength(0);
  });

  it("cancels replaced-key toast timers and fades out + removes on dismiss", () => {
    const store = new ToastStore();
    const id1 = store.push("First", "info", { key: "billing", ms: 4000 });
    expect(store.getSnapshot().map((t) => t.id)).toEqual([id1]);

    // Replace with same key at t=1000ms: old timer must be cancelled
    vi.advanceTimersByTime(1000);
    const id2 = store.push("Second", "success", { key: "billing", ms: 4000 });
    expect(store.getSnapshot()).toHaveLength(1);
    expect(store.getSnapshot()[0]!.id).toBe(id2);

    // At t=4100ms (past id1's 4000ms life, before id2's 5000ms life), id2 is still active
    vi.advanceTimersByTime(3100);
    expect(store.getSnapshot()).toHaveLength(1);
    expect(store.getSnapshot()[0]!.leaving).toBeUndefined();

    // Explicit dismiss marks leaving immediately and removes after 200ms
    store.dismiss(id2);
    expect(store.getSnapshot()[0]!.leaving).toBe(true);
    vi.advanceTimersByTime(200);
    expect(store.getSnapshot()).toHaveLength(0);
  });
});

describe("ToastStore: time to read and to act", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("a plain toast leaves after 4 s; an error stays 6 s; one with a button (Undo, Open) stays 7 s", () => {
    const store = new ToastStore();
    store.push("Saved", "success");
    store.push("Could not save", "error");
    store.push("Deleted", "success", { action: { label: "Undo", onClick: () => {} } });
    vi.advanceTimersByTime(4000);
    expect(store.getSnapshot().map((t) => t.text)).toEqual(["Could not save", "Deleted"]);
    vi.advanceTimersByTime(2000);
    expect(store.getSnapshot().map((t) => t.text)).toEqual(["Deleted"]);
    vi.advanceTimersByTime(1000);
    expect(store.getSnapshot()).toHaveLength(0);
    store.dispose();
  });

  it("a toast under the pointer or the keyboard stays, and leaves 2 s after they move away", () => {
    const store = new ToastStore();
    const id = store.push("Deleted", "success", { action: { label: "Undo", onClick: () => {} } });
    vi.advanceTimersByTime(6000);
    store.hold(id);
    vi.advanceTimersByTime(60_000);
    expect(store.getSnapshot()).toHaveLength(1);
    expect(store.getSnapshot()[0]!.leaving).toBeUndefined();
    store.release(id);
    vi.advanceTimersByTime(1700);
    expect(store.getSnapshot()[0]!.leaving).toBeUndefined();
    vi.advanceTimersByTime(300);
    expect(store.getSnapshot()).toHaveLength(0);
    // Releasing a toast that was never held does not shorten its life.
    const id2 = store.push("Saved", "success");
    store.release(id2);
    vi.advanceTimersByTime(3000);
    expect(store.getSnapshot()).toHaveLength(1);
    store.dispose();
  });
});

describe("Non-overlapping async poll helper pattern (FE-003)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("connect-flow and learn poll modules contain zero setInterval(async patterns", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const base = path.resolve(__dirname);
    for (const rel of [
      "connect-flow.tsx",
      "../learn/capture/capture-sheet.tsx",
      "../learn/teach/grading.tsx",
    ]) {
      const src = fs.readFileSync(path.join(base, rel), "utf8");
      expect(src, rel).not.toMatch(/setInterval\s*\(\s*async/);
    }
    // Sanity check happy-dom root mount/unmount works cleanly
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => { root.render(createElement("span", null, "ok")); });
    await act(async () => { root.unmount(); });
  });
});
