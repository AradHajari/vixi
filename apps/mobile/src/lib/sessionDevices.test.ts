import type { ComputerNode, SessionDevices } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { attachedDevice, deviceRows, deviceStatusLine } from "./sessionDevices";

const pc = (id: string, name: string, online: boolean): ComputerNode => ({ id, name, os: "macos", online, last_seen: null, caps: [] });
const dev = (deviceId: string, state: "connected" | "disconnected", isDefault = false): SessionDevices["devices"][number] => ({ deviceId, state, addedBy: "user", addedAt: 1, lastUsedAt: null, isDefault });

describe("a chat's computers on the phone", () => {
  const computers = [pc("a", "Studio", true), pc("b", "Laptop", false), pc("c", "Old PC", true)];

  it("lists every paired computer, the default first, with online state", () => {
    const rows = deviceRows(computers, { devices: [dev("b", "connected"), dev("a", "connected", true), dev("c", "disconnected")], defaultDeviceId: "a" });
    expect(rows.map((r) => [r.id, r.connected, r.isDefault, r.online])).toEqual([["a", true, true, true], ["b", true, false, false], ["c", false, false, true]]);
    expect(attachedDevice(rows)?.name).toBe("Studio");
    expect(deviceStatusLine(rows[0]!)).toBe("Online. Vixi uses this one first.");
    expect(deviceStatusLine(rows[2]!)).toBe("Online. Not used in this chat.");
  });

  it("falls back to the session row, then the node origin, and to no device for a cloud chat", () => {
    const fromRow = deviceRows(computers, null, { devices: [{ id: "b", name: "Laptop", os: "macos", online: false, state: "connected", isDefault: false, lastUsedAt: null }] });
    expect(attachedDevice(fromRow)).toMatchObject({ id: "b", isDefault: true, online: false });
    const fromOrigin = deviceRows(computers, null, { origin: { kind: "node", deviceId: "c", name: "Old PC", os: "windows" } as never });
    expect(attachedDevice(fromOrigin)?.id).toBe("c");
    expect(attachedDevice(deviceRows(computers, { devices: [], defaultDeviceId: null }))).toBeNull();
  });

  it("never shows two defaults and skips devices that are no longer paired", () => {
    const rows = deviceRows(computers, { devices: [dev("a", "connected", true), dev("b", "connected", true), dev("gone", "connected")], defaultDeviceId: null });
    expect(rows.filter((r) => r.isDefault)).toHaveLength(1);
    expect(rows.some((r) => r.id === "gone")).toBe(false);
  });
});

describe("deviceRows: browsers", () => {
  it("leaves browser extensions out: the chat cannot connect them", () => {
    const chrome: ComputerNode = { id: "b1", name: "Chrome", os: "chrome", online: true, last_seen: null, caps: ["browser"], computer: false };
    expect(deviceRows([chrome], null)).toEqual([]);
    expect(deviceRows([chrome, pc("n1", "Mac", true)], null).map((r) => r.id)).toEqual(["n1"]);
  });
});
