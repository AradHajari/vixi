import { describe, expect, it, vi } from "vitest";
import type { ComputerNode, Device } from "@hermes/protocol";
import { DeviceStore, isDevicePresence } from "./device-store";

const node = (id: string, over: Partial<ComputerNode> = {}): ComputerNode => ({ id, name: `Mac ${id}`, os: "macos", online: true, last_seen: null, caps: ["terminal"], computer: true, ...over });
const dev = (id: string, over: Partial<Device> = {}): Device => ({ id, name: `Mac ${id}`, platform: "node", createdAt: "2026-01-01T00:00:00Z", lastSeenAt: "2026-01-02T00:00:00Z", revokedAt: null, os: "macos", ...over });

function fake(nodes: () => ComputerNode[] | Promise<ComputerNode[]>, devices: () => Device[] | Promise<Device[]>) {
  const calls = { nodes: 0, devices: 0 };
  return { calls, client: { nodes: async () => { calls.nodes++; return nodes(); }, devices: async () => { calls.devices++; return devices(); } } };
}

describe("DeviceStore", () => {
  it("merges the instance's computers with paired-but-offline device rows", async () => {
    const f = fake(() => [node("a")], () => [dev("a"), dev("b"), dev("p", { platform: "ios" })]);
    const s = new DeviceStore(f.client, { userId: "u1" });
    expect(s.getState().computers).toBeNull();
    await s.refresh();
    const st = s.getState();
    expect(st.source).toBe("live");
    expect(st.computers?.map((c) => [c.id, c.online])).toEqual([["a", true], ["b", false]]);
    expect(st.devices?.map((d) => d.id)).toEqual(["a", "b", "p"]);
    expect(s.online("a")).toBe(true);
    expect(s.online("nope")).toBeUndefined();
  });

  it("a device.presence event flips the flag at once and reloads shortly after it comes online", async () => {
    vi.useFakeTimers();
    try {
      let online = false;
      const f = fake(() => [node("a", { online })], () => [dev("a")]);
      const s = new DeviceStore(f.client, { userId: "u1" });
      await s.refresh();
      expect(s.online("a")).toBe(false);
      let seen = 0;
      s.subscribe(() => { seen++; });
      online = true;
      s.applyPresence({ deviceId: "a", online: true, at: new Date().toISOString() });
      expect(s.online("a")).toBe(true);   // no poll, no wait
      expect(seen).toBe(1);
      expect(f.calls.nodes).toBe(1);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(f.calls.nodes).toBe(2);
      s.applyPresence({ deviceId: "a", online: false, at: new Date().toISOString() });
      expect(s.online("a")).toBe(false);
      expect(s.lastSeen("a")).toBeGreaterThan(0);
      s.applyPresence({ nope: true });    // off-contract: ignored
      expect(isDevicePresence({ deviceId: "a", online: "yes" })).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("an older presence event arriving late does not undo a newer one, and a fresh list beats old events", async () => {
    let t = 1_000;
    let online = true;
    const f = fake(() => [node("a", { online })], () => [dev("a")]);
    const s = new DeviceStore(f.client, { userId: "u1", now: () => t });
    await s.refresh();
    t = 2_000;
    s.applyPresence({ deviceId: "a", online: false, at: new Date(5_000).toISOString() });
    s.applyPresence({ deviceId: "a", online: true, at: new Date(4_000).toISOString() });
    expect(s.online("a")).toBe(false);
    t = 3_000;
    await s.refresh(); // the instance says online, read after the event arrived
    expect(s.online("a")).toBe(true);
  });

  it("while Vixi wakes (the instance read fails) the paired list stands in: never an empty 'no computers'", async () => {
    let up = false;
    const f = fake(() => { if (!up) throw new Error("waking"); return [node("a")]; }, () => [dev("a"), dev("b")]);
    const s = new DeviceStore(f.client, { userId: "u1" });
    await s.refresh();
    let st = s.getState();
    expect(st.source).toBe("paired");
    expect(st.computers?.map((c) => c.id)).toEqual(["a", "b"]);
    expect(st.error).toBeInstanceOf(Error);
    s.applyPresence({ deviceId: "a", online: true }); // presence still works without the instance
    expect(s.online("a")).toBe(true);
    up = true;
    await s.refresh();
    st = s.getState();
    expect(st.source).toBe("live");
    expect(st.error).toBeNull();
    // The instance fails again later: its last answer stays instead of dropping to all-offline.
    up = false;
    await s.refresh();
    expect(s.getState().source).toBe("live");
    expect(s.online("a")).toBe(true);
  });

  it("both reads failing leaves the list unknown (null), not empty", async () => {
    const f = fake(() => { throw new Error("x"); }, () => { throw new Error("y"); });
    const s = new DeviceStore(f.client, { userId: "u1" });
    await s.refresh();
    expect(s.getState().computers).toBeNull();
    expect(s.getState().error).toBeInstanceOf(Error);
  });

  it("user switch: the previous account's computers are gone at once, and its late answer is dropped", async () => {
    let release: (v: ComputerNode[]) => void = () => undefined;
    let first = true;
    const f = fake(() => (first ? new Promise<ComputerNode[]>((r) => { release = r; }) : [node("z")]), () => (first ? [dev("a")] : [dev("z")]));
    const s = new DeviceStore(f.client, { userId: "u1" });
    const p = s.refresh();
    s.applyPresence({ deviceId: "a", online: true });
    s.setUser("u2");
    expect(s.getState()).toMatchObject({ userId: "u2", computers: null, devices: null, source: null });
    expect(s.online("a")).toBeUndefined();
    first = false;
    release([node("a")]); // u1's answer lands after the switch
    await p;
    expect(s.getState().computers).toBeNull();
    await s.refresh();
    expect(s.getState().computers?.map((c) => c.id)).toEqual(["z"]);
    s.setUser(null);
    expect(s.getState().computers).toBeNull();
  });

  it("revoke and rename show at once; concurrent refreshes share one request pair", async () => {
    const f = fake(() => [node("a"), node("b")], () => [dev("a"), dev("b")]);
    const s = new DeviceStore(f.client, { userId: "u1" });
    await Promise.all([s.refresh(), s.refresh(), s.refresh()]);
    expect(f.calls.nodes).toBe(2); // one running + one "again", not three
    s.rename("a", "Studio");
    s.remove("b");
    expect(s.getState().computers?.map((c) => c.name)).toEqual(["Studio"]);
    expect(s.getState().devices?.map((d) => d.id)).toEqual(["a"]);
  });

  it("a computer whose device row is revoked is dropped even while the instance still lists it", async () => {
    const f = fake(() => [node("a"), node("b")], () => [dev("a"), dev("b", { revokedAt: "2026-01-03T00:00:00Z" })]);
    const s = new DeviceStore(f.client, { userId: "u1" });
    await s.refresh();
    expect(s.getState().computers?.map((c) => c.id)).toEqual(["a"]);
  });

  it("shows control's rows before the instance answers, then the live status when it does", async () => {
    let release!: (v: ComputerNode[]) => void;
    const f = fake(() => new Promise<ComputerNode[]>((r) => { release = r; }), () => [dev("a"), dev("p", { platform: "ios" })]);
    const s = new DeviceStore(f.client, { userId: "u1" });
    const done = s.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.getState().devices?.map((d) => d.id)).toEqual(["a", "p"]);
    expect(s.getState().source).toBe("paired");
    expect(s.getState().computers?.map((c) => [c.id, c.online])).toEqual([["a", false]]);
    release([node("a")]);
    await done;
    expect(s.getState().source).toBe("live");
    expect(s.getState().computers?.map((c) => [c.id, c.online])).toEqual([["a", true]]);
  });

  it("a revoke during an in-flight refresh stays gone when the stale answer lands, until the server confirms", async () => {
    let release!: (v: Device[]) => void;
    let rows: () => Device[] | Promise<Device[]> = () => [dev("a"), dev("b")];
    const f = fake(() => [node("a"), node("b")], () => rows());
    const s = new DeviceStore(f.client, { userId: "u1" });
    await s.refresh();
    rows = () => new Promise<Device[]>((r) => { release = r; });
    const stale = s.refresh();
    s.remove("b");
    release([dev("a"), dev("b")]);   // started before the revoke
    await stale;
    expect(s.getState().devices?.map((d) => d.id)).toEqual(["a"]);
    expect(s.getState().computers?.map((c) => c.id)).toEqual(["a"]);
    rows = () => [dev("a")];          // the server confirms
    await s.refresh();
    rows = () => [dev("a"), dev("b")];  // and a device of that id that comes back later is shown again
    await s.refresh();
    expect(s.getState().devices?.map((d) => d.id)).toEqual(["a", "b"]);
  });

  it("never asks the instance while it is not running, and reloads when it starts running", async () => {
    const f = fake(() => [node("a")], () => [dev("a")]);
    const s = new DeviceStore(f.client, { userId: "u1", instanceRunning: false });
    await s.refresh();
    expect(f.calls).toEqual({ nodes: 0, devices: 1 });
    expect(s.getState().source).toBe("paired");
    expect(s.getState().error).toBeNull();
    s.setInstanceRunning(true);
    await vi.waitFor(() => expect(s.getState().source).toBe("live"));
    expect(f.calls.nodes).toBe(1);
  });
});
