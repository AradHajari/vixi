"use client";
// S9 (owner PDF p2-3): a paired browser (Chrome extension, Safari) reads "connected" while its pairing exists, even when
// the extension has not been online for days. Control sends each paired browser's own online state and last-seen time
// (GET /v1/connections `browsers`); live `device.presence` events from the device store win over that snapshot, so the
// Connections row and the BrowserDialog flip the moment the extension links again or drops.
import type { BrowserPresence, Connection } from "@hermes/protocol";
import { useDevices, useDeviceStore } from "./use-devices";

export interface BrowserPresenceView {
  /** Each paired browser with its live online flag. Empty when the server sent no list (older control): unknown. */
  browsers: BrowserPresence[];
  /** Paired, the list is known, and none of its browsers is online now: say "not connected right now", offer Reconnect. */
  stale: boolean;
  /** The browser seen most recently (the one to name in "last seen …"). */
  latest: BrowserPresence | null;
}

/** Pure: the view from the server's list and a live-online lookup (undefined = no live word, keep the server's). */
export function browserPresence(c: Pick<Connection, "kind" | "state" | "browsers">, live: (id: string) => boolean | undefined): BrowserPresenceView {
  if (c.kind !== "extension" || c.state !== "connected" || !c.browsers?.length) return { browsers: [], stale: false, latest: null };
  const browsers = c.browsers.map((b) => ({ ...b, online: live(b.id) ?? b.online }));
  const t = (b: BrowserPresence) => (b.lastSeenAt ? Date.parse(b.lastSeenAt) || 0 : 0);
  const latest = [...browsers].sort((a, b) => t(b) - t(a))[0] ?? null;
  return { browsers, stale: !browsers.some((b) => b.online), latest };
}

export function useBrowserPresence(c: Pick<Connection, "kind" | "state" | "browsers">): BrowserPresenceView {
  const store = useDeviceStore();
  useDevices(); // re-render on presence events
  return browserPresence(c, (id) => store.online(id));
}
