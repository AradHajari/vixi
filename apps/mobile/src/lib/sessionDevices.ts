// A chat's computers on the phone (devices-live contract A-C): which paired computers this chat may use, which one is
// the default, and whether each is online. Pure; the sheet and header chip live in components/chat/DeviceSheet.tsx.
import type { ComputerNode, Session, SessionDevices } from "@hermes/client";
import { ownComputers } from "./computers";

export interface DeviceRow {
  id: string; name: string; os: string; online: boolean;
  /** Connected to this chat now (Vixi may use it here). */
  connected: boolean;
  isDefault: boolean;
}

const isComputerId = (c: ComputerNode, id: string) => c.id === id || c.node_id === id;

/**
 * One row per paired computer, connected ones first (the default on top), then by name. `server` = the instance's answer
 * for this chat; without it (not loaded, older instance) the session row's own `devices` / node origin stand in.
 * A device the chat names that is no longer paired is left out: it cannot be connected again from here. Browser
 * extensions are left out too: the instance refuses to connect a node that is not a computer.
 */
export function deviceRows(computers: ComputerNode[], server: SessionDevices | null, row?: Pick<Session, "devices" | "origin"> | null): DeviceRow[] {
  const state = new Map<string, { connected: boolean; isDefault: boolean }>();
  if (server) {
    for (const d of server.devices) state.set(d.deviceId, { connected: d.state === "connected", isDefault: d.state === "connected" && (d.isDefault || server.defaultDeviceId === d.deviceId) });
  } else if (row?.devices?.length) {
    for (const d of row.devices) state.set(d.id, { connected: d.state !== "disconnected", isDefault: d.state !== "disconnected" && d.isDefault });
  } else if (row?.origin?.kind === "node" && row.origin.deviceId) {
    state.set(row.origin.deviceId, { connected: true, isDefault: true });
  }
  const rows = ownComputers(computers).map((c): DeviceRow => {
    const s = [...state.entries()].find(([id]) => isComputerId(c, id))?.[1];
    return { id: c.id, name: c.name || "Computer", os: c.os ?? "", online: !!c.online, connected: !!s?.connected, isDefault: !!s?.isDefault };
  });
  // Exactly one default among the connected ones (the first connected when the server names none).
  const connected = rows.filter((r) => r.connected);
  if (connected.length && !connected.some((r) => r.isDefault)) connected[0]!.isDefault = true;
  let seen = false;
  for (const r of rows) { if (r.isDefault) { if (seen) r.isDefault = false; seen = true; } }
  const rank = (r: DeviceRow) => (r.isDefault ? 0 : r.connected ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The computer the header shows: the chat's default, else its first connected one, else none (the chat runs in the cloud). */
export const attachedDevice = (rows: DeviceRow[]): DeviceRow | null => rows.find((r) => r.isDefault) ?? rows.find((r) => r.connected) ?? null;

/** One plain line under a computer's name. */
export function deviceStatusLine(r: DeviceRow): string {
  const on = r.online ? "Online" : "Offline";
  if (!r.connected) return `${on}. Not used in this chat.`;
  return r.isDefault ? `${on}. Vixi uses this one first.` : `${on}. Connected to this chat.`;
}
