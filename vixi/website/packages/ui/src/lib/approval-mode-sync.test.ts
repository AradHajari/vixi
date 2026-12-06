import { describe, expect, it } from "vitest";
import { ModeSync, type ModeSyncView } from "./approval-mode-sync";

/** A promise resolved or rejected by hand, to land server answers in any order. */
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function harness() {
  const views: ModeSyncView<string>[] = [];
  const sync = new ModeSync<string>((v) => views.push(v));
  return { sync, views, last: () => views[views.length - 1]! };
}

describe("ModeSync (QA-003: the Ask / Smart / Auto control responds at once and never flips back)", () => {
  it("a pick shows synchronously, before any server answer", () => {
    const { sync, last } = harness();
    void sync.pick("auto", () => new Promise(() => undefined));
    expect(last()).toEqual({ state: "auto", busy: true });
  });

  it("the initial load landing after a pick is ignored", async () => {
    const { sync, last } = harness();
    const get = deferred<string>();
    const put = deferred<string>();
    void sync.load(() => get.promise);
    void sync.pick("auto", () => put.promise);
    get.resolve("manual");            // the state before the pick
    await tick();
    expect(last().state).toBe("auto");
    put.resolve("auto");
    await tick();
    expect(last()).toEqual({ state: "auto", busy: false });
  });

  it("out-of-order PUT answers: only the latest pick shows", async () => {
    const { sync, last } = harness();
    const a = deferred<string>(), b = deferred<string>();
    void sync.pick("auto", () => a.promise);
    void sync.pick("smart", () => b.promise);
    b.resolve("smart");
    await tick();
    expect(last()).toEqual({ state: "smart", busy: false });
    a.resolve("auto");                // the older answer lands last
    await tick();
    expect(last().state).toBe("smart");
  });

  it("a failed pick goes back to the latest confirmed state and reports the error", async () => {
    const { sync, last } = harness();
    await sync.load(async () => "manual");
    const err = await sync.pick("auto", async () => { throw new Error("offline"); });
    expect(err).toBeInstanceOf(Error);
    expect(last()).toEqual({ state: "manual", busy: false });
  });

  it("an older pick's failure never reverts a newer pick", async () => {
    const { sync, last } = harness();
    await sync.load(async () => "manual");
    const a = deferred<string>(), b = deferred<string>();
    const first = sync.pick("smart", () => a.promise);
    void sync.pick("auto", () => b.promise);
    a.reject(new Error("timeout"));
    expect(await first).toBeNull();   // nothing to tell: a newer pick decides
    expect(last().state).toBe("auto");
    b.resolve("auto");
    await tick();
    expect(last()).toEqual({ state: "auto", busy: false });
  });

  it("the latest pick failed, then an older one landed: the older one is the state now", async () => {
    const { sync, last } = harness();
    await sync.load(async () => "manual");
    const a = deferred<string>(), b = deferred<string>();
    void sync.pick("smart", () => a.promise);
    void sync.pick("auto", () => b.promise);
    b.reject(new Error("offline"));
    await tick();
    expect(last().state).toBe("manual");
    a.resolve("smart");
    await tick();
    expect(last()).toEqual({ state: "smart", busy: false });
  });

  it("a load dropped by a pick still counts as the state to go back to", async () => {
    const { sync, last } = harness();
    const get = deferred<string>();
    void sync.load(() => get.promise);
    const put = deferred<string>();
    const p = sync.pick("auto", () => put.promise);
    get.resolve("smart");
    await tick();
    put.reject(new Error("offline"));
    await p;
    expect(last().state).toBe("smart");
  });

  it("another chat drops every answer still in flight", async () => {
    const { sync, last } = harness();
    const get = deferred<string>(), put = deferred<string>();
    void sync.load(() => get.promise);
    void sync.pick("auto", () => put.promise);
    sync.reset();
    get.resolve("manual");
    put.resolve("auto");
    await tick();
    expect(last()).toEqual({ state: null, busy: false });
  });

  it("QA-039: a later load (focus, another device's change) replaces the shown state", async () => {
    const { sync, last } = harness();
    await sync.load(async () => "manual");
    await sync.pick("auto", async () => "auto");
    expect(await sync.load(async () => "smart")).toBe(true);
    expect(last().state).toBe("smart");
  });

  it("QA-039: a refresh that was in flight when the person picked is ignored", async () => {
    const { sync, last } = harness();
    await sync.load(async () => "manual");
    const get = deferred<string>();
    void sync.load(() => get.promise);
    void sync.pick("auto", async () => "auto");
    get.resolve("smart");
    await tick();
    expect(last().state).toBe("auto");
  });

  it("QA-039: reset(seed) shows the cached state of the chat at once, so a chat switch never flashes the default", () => {
    const { sync, last } = harness();
    sync.reset("smart");
    expect(last()).toEqual({ state: "smart", busy: false });
    sync.reset();
    expect(last().state).toBeNull();
  });
});
