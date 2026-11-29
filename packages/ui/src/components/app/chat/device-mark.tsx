"use client";
// "From <device>" under a user message (FEATURES C4): which of your devices sent it. The instance records the device id
// (from the edge-authenticated token); names come from the device store here, so renaming a device updates old messages.
import { useEffect, useMemo, useState } from "react";
import type { Device, HermesClient } from "@hermes/client";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { useDevices } from "../use-devices";
import { UiGlyph, type UiGlyphName } from "./tool-icons";

export type DeviceDirectory = ReadonlyMap<string, Device>;
type Directory = DeviceDirectory;

const missed = new Set<string>();
/** Removed devices by account (`/v1/devices?include=revoked`, read once when a message names an id the store lacks):
 *  their names, so "From iPhone (removed)" instead of an anonymous "From a removed device". */
const removedByUser = new Map<string, Promise<Device[]>>();

/**
 * The account's devices by id, from the one device store (it is per signed-in account, so names never leak from one
 * account to the next). An id the store does not know (a device paired since its last read) asks for one reload.
 */
export function useDeviceDirectory(client: HermesClient, ids: readonly string[]): Directory | null {
  const { devices: store, user } = useApp();
  const rows = useDevices().devices;
  const [removed, setRemoved] = useState<{ user: string; rows: Device[] } | null>(null);
  const dir = useMemo<Directory | null>(() => {
    if (!rows) return null;
    const m = new Map(rows.map((d) => [d.id, d] as const));
    // a removed device keeps its name (marked revoked) for the messages it sent
    if (removed?.user === user.id) for (const d of removed.rows) if (d.revokedAt && !m.has(d.id)) m.set(d.id, d);
    return m;
  }, [rows, removed, user.id]);
  const key = [...new Set(ids)].sort().join(",");
  useEffect(() => {
    if (!key || !dir) return;
    const unknown = key.split(",").filter((id) => !dir.has(id));
    const fresh = unknown.filter((id) => !missed.has(`${user.id}:${id}`));
    if (fresh.length) {
      fresh.forEach((id) => missed.add(`${user.id}:${id}`));
      store.refreshSoon(0);
    }
    if (!unknown.length) return;
    let live = true;
    let p = removedByUser.get(user.id);
    if (!p) { p = client.devices({ includeRevoked: true }).catch(() => [] as Device[]); removedByUser.set(user.id, p); }
    void p.then((list) => { if (live) setRemoved((cur) => (cur?.user === user.id && cur.rows === list ? cur : { user: user.id, rows: list })); });
    return () => { live = false; };
  }, [store, dir, key, user.id, client]);
  return dir;
}

const glyphFor = (d: Device | undefined): UiGlyphName =>
  d?.platform === "ios" || d?.platform === "android" ? "phone" : d?.platform === "web" || d?.platform === "browser" ? "globe" : "laptop";

export function DeviceMark({ deviceId, thisDevice, dir }: { deviceId: string; thisDevice: string | null; dir: Directory | null }) {
  const t = useT("app.chat.origin");
  const d = dir?.get(deviceId);
  if (!dir && deviceId !== thisDevice) return null; // names still loading: no flash of "removed device"
  // A removed device is named when its name is known ("From iPhone (removed)"), so the caption still says where it came from.
  const text = deviceId === thisDevice ? t("fromThisDevice") : d && !d.revokedAt ? t("fromDevice", { name: d.name })
    : d?.name ? t("fromRemovedNamed", { name: d.name }) : t("fromRemovedDevice");
  return (
    <span className="vx-fade flex max-w-[80%] items-center gap-1 pe-1 text-fs-12 text-faint-text" title={text} aria-label={text} data-testid="device-mark">
      <UiGlyph name={glyphFor(d)} className="size-3 shrink-0" strokeWidth={1.8} />
      <span className="truncate" aria-hidden>{text}</span>
    </span>
  );
}
