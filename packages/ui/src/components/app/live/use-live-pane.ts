"use client";
// What the Live pane shows (focus, fullscreen, the phone pager's page), kept by the chat page so the header chips and the
// tool cards' "Watch live" can point it at one device, and so only visible tiles get frames.
import { useCallback, useEffect, useMemo, useState } from "react";
import { SCREEN_MAX_WATCH, type ScreenDevice } from "@hermes/protocol";
import { expandedScreen, isBrowserScreen, liveScreens, watchedDevices } from "../../../lib/devices-ui";

/** `d:<deviceId>` or `t:<browser tab id>`. */
export type LiveKey = string;
export const devKey = (id: string): LiveKey => `d:${id}`;
export const tabKey = (id: string): LiveKey => `t:${id}`;
export const keyId = (k: LiveKey): string => k.slice(2);

export interface LivePaneState {
  focus: LiveKey | null; setFocus: (k: LiveKey | null) => void;
  full: boolean; setFull: (v: boolean) => void;
  /** Narrow pane (phones): one tile per page with a segmented picker. */
  pager: boolean; setPager: (v: boolean) => void;
  page: LiveKey | null; setPage: (k: LiveKey | null) => void;
  /** The list's open tile as the person picked it (null = the newest one); only one tile is open at a time. */
  expanded: LiveKey | null; setExpanded: (k: LiveKey | null) => void;
  /** Bring one screen forward in the list (and on its phone page) without leaving the list ("Watch live", following a step). */
  reveal: (k: LiveKey) => void;
}

export function useLivePane(sessionId: string | null): LivePaneState {
  const [focus, setFocus] = useState<LiveKey | null>(null);
  const [full, setFull] = useState(false);
  const [pager, setPager] = useState(false);
  const [page, setPage] = useState<LiveKey | null>(null);
  const [expanded, setExpanded] = useState<LiveKey | null>(null);
  useEffect(() => { setFocus(null); setFull(false); setPage(null); setExpanded(null); }, [sessionId]);
  const focusAndPage = useCallback((k: LiveKey | null) => { setFocus(k); if (k) setPage(k); }, []);
  const reveal = useCallback((k: LiveKey) => { setFocus(null); setFull(false); setExpanded(k); setPage(k); }, []);
  return { focus, setFocus: focusAndPage, full, setFull, pager, setPager, page, setPage, expanded, setExpanded, reveal };
}

/** What the pane shows, as the pane itself lists it (same filter and order): ids newest first. `tabs` = cloud browser tabs (they keep a quiet computer out). */
export function listedIds(devices: ScreenDevice[], s: LivePaneState, tabs = 0, now = Date.now()): string[] {
  const keep = (id: string) => s.focus === devKey(id) || s.page === devKey(id) || s.expanded === devKey(id);
  return liveScreens(devices, { now, keep, fallbackAll: tabs === 0 }).map((d) => d.deviceId);
}

/**
 * Device ids to stream frames for, given what is on screen: the one open tile in the list (collapsed rows never get frames),
 * the focused one, or the phone page shown.
 */
export function useWatch(open: boolean, devices: ScreenDevice[], s: LivePaneState, tabs = 0): string[] {
  const ids = listedIds(devices, s, tabs);
  const focusDev = s.focus?.startsWith("d:") ? keyId(s.focus) : null;
  const tabFocused = !!s.focus?.startsWith("t:");
  const pageDev = s.page?.startsWith("d:") && ids.includes(keyId(s.page)) ? keyId(s.page) : (s.pager ? ids[0] ?? null : null);
  const listOpen = expandedScreen(ids, s.expanded?.startsWith("d:") ? keyId(s.expanded) : null);
  const list = watchedDevices({ open: open && !(tabFocused && !s.pager && !s.full), devices, focus: focusDev ?? listOpen, pager: s.pager && !s.full, page: pageDev });
  // Every browser tab in the list gets one picture for its row: the server photographs a tab Vixi is not using once and then
  // parks it, so watching an idle tab costs nothing after that. A computer's whole screen is only streamed while its tile is open.
  if (open && !(s.pager && !s.full)) {
    for (const d of devices) if (isBrowserScreen(d) && d.online && d.canView && !list.includes(d.deviceId)) list.push(d.deviceId);
  }
  const key = list.slice(0, SCREEN_MAX_WATCH).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => key ? key.split(",") : [], [key]);
}
