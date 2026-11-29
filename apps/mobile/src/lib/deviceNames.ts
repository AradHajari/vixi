// "From <device>" under a user message (FEATURES C4): device names for the ids the instance recorded. Loaded once per
// app session from /v1/devices?include=revoked (again once per id that is missing, e.g. a device paired since), so a
// rename shows on old messages too, and a removed device keeps its name ("From iPhone (removed)"). Same wording as the web app.
import type { ComputerNode, Device, Session } from "@hermes/client";
import { useEffect, useState } from "react";
import { trf, tr } from "@/i18n";
import { hermes } from "./hermes";

type Directory = ReadonlyMap<string, Device>;
let cache: Directory | null = null;
let inflight: Promise<Directory> | null = null;
const missed = new Set<string>();

function load(): Promise<Directory> {
  if (!inflight) {
    inflight = hermes.devices({ includeRevoked: true }).then(
      (list) => { cache = new Map(list.map((d) => [d.id, d])); return cache; },
      () => cache ?? new Map(),
    ).finally(() => { inflight = null; });
  }
  return inflight;
}

export function useDeviceDirectory(ids: readonly string[]): Directory | null {
  const [dir, setDir] = useState<Directory | null>(cache);
  const key = [...new Set(ids)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    let live = true;
    const fresh = cache && key.split(",").filter((id) => !cache!.has(id) && !missed.has(id));
    if (cache && !fresh?.length) { setDir(cache); return; }
    fresh?.forEach((id) => missed.add(id));
    void load().then((d) => { if (live) setDir(d); });
    return () => { live = false; };
  }, [key]);
  return dir;
}

export interface DeviceLabel { text: string; icon: "phone-portrait-outline" | "laptop-outline" | "globe-outline" }

/** The caption for one message, or null while names are still loading (no flash of "a removed device"). */
export function deviceLabel(deviceId: string, thisDevice: string | null, dir: Directory | null): DeviceLabel | null {
  const d = dir?.get(deviceId);
  const icon: DeviceLabel["icon"] = d?.platform === "ios" || d?.platform === "android" ? "phone-portrait-outline"
    : d?.platform === "web" || d?.platform === "browser" ? "globe-outline" : "laptop-outline";
  if (deviceId === thisDevice) return { text: tr("From this device"), icon: d ? icon : "phone-portrait-outline" };
  if (!dir) return null;
  if (d && !d.revokedAt) return { text: trf("From {name}", { name: d.name }), icon };
  // A removed device is named when its name is known, so the caption still says where the message came from.
  return { text: d?.name ? trf("From {name} (removed)", { name: d.name }) : tr("From a removed device"), icon };
}

/**
 * A chat whose computer was removed (owner PDF p5, S4; web lib/devices-ui.ts removedOrigin): the chat's node origin names
 * a device the account no longer has. Only once the paired computers are loaded and none answers to it, so a slow load
 * or an offline computer never reads as "removed". Returns the name the chat knew it by, else null.
 */
export function removedOrigin(origin: Session["origin"] | null | undefined, computers: ReadonlyArray<Pick<ComputerNode, "id" | "node_id">> | null | undefined): { id: string; name: string } | null {
  if (origin?.kind !== "node" || !origin.deviceId || !computers) return null;
  const id = origin.deviceId;
  if (computers.some((c) => c.id === id || c.node_id === id)) return null;
  return { id, name: origin.name || "" };
}
