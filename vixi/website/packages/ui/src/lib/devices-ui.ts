// Pure helpers for multi-device chats and live screens (docs/handoffs/devices-live-contract.md §E). Unit tested in
// devices-ui.test.ts. No React here: the hooks (components/app/live/*) and the sidebar call these.
import type { ComputerNode, Device, Session, SessionDeviceInfo } from "@hermes/client";
import type { ScreenDevice, ScreenFrame, ScreenInput, ScreenPoint } from "@hermes/protocol";
import { sessionTime, type SessionLike } from "./chat-ui";

export type OsKind = "macos" | "windows" | "linux" | "other";

/** macOS / Windows / Linux from whatever the server sends ("darwin", "macos", "Windows 11", "ubuntu"…). */
export function osKind(os: string | null | undefined): OsKind {
  const s = (os ?? "").toLowerCase();
  if (/mac|darwin|os ?x/.test(s)) return "macos";
  if (/win/.test(s)) return "windows";
  if (/linux|ubuntu|debian|fedora|arch/.test(s)) return "linux";
  return "other";
}

/** A device a chat used, as rows and chips show it. */
export interface DeviceRef { id: string; name: string; os: string; online?: boolean; state?: "connected" | "disconnected"; isDefault?: boolean }

/** The devices a chat used: `Session.devices` (every device ever connected), else its node origin, else none (cloud). */
export function sessionDeviceRefs(s: Pick<Session, "devices" | "origin">): DeviceRef[] {
  if (Array.isArray(s.devices) && s.devices.length) return s.devices.map((d: SessionDeviceInfo) => ({ id: d.id, name: d.name, os: d.os ?? "", online: d.online, state: d.state, isDefault: d.isDefault }));
  const o = s.origin;
  if (o?.kind === "node" && o.deviceId) return [{ id: o.deviceId, name: o.name, os: o.os ?? "", online: o.online, state: "connected", isDefault: true }];
  return [];
}

/**
 * A chat whose computer was removed (owner PDF p5, S4): the chat's node origin names a device the account no longer has.
 * Only once the account's device rows are loaded (`devices`, control's list of signed-in devices, never revoked ones), and
 * only when no live computer answers to it either, so a slow load or an instance-only node never reads as "removed".
 * Returns the name the chat knew it by, else null (a cloud chat, a computer still paired, or not known yet).
 */
export function removedOrigin(
  origin: Session["origin"] | null | undefined,
  devices: ReadonlyArray<Pick<Device, "id" | "revokedAt">> | null | undefined,
  computers: ReadonlyArray<Pick<ComputerNode, "id" | "node_id">> | null | undefined,
): { id: string; name: string } | null {
  if (origin?.kind !== "node" || !origin.deviceId || !devices) return null;
  const id = origin.deviceId;
  if (devices.some((d) => d.id === id && !d.revokedAt)) return null;
  if ((computers ?? []).some((c) => c.id === id || c.node_id === id)) return null;
  return { id, name: origin.name || "" };
}

/** All · Vixi cloud · one device (its id). */
export type DeviceFilter = "all" | "cloud" | string;
/** "workspace": workspaces contract §D1 (helpers in lib/workspaces-ui.ts). */
export type GroupBy = "date" | "device" | "workspace";

export interface DeviceCount { id: string; name: string; os: string; count: number; online?: boolean }
/** Counts for the filter menu: every device any chat used (newest use first), chats with no device, and all. */
export function deviceCounts<S extends Pick<Session, "devices" | "origin"> & SessionLike>(list: S[]): { all: number; cloud: number; devices: DeviceCount[] } {
  const by = new Map<string, DeviceCount & { at: number }>();
  let cloud = 0;
  for (const s of list) {
    const refs = sessionDeviceRefs(s);
    if (!refs.length) { cloud++; continue; }
    const t = sessionTime(s);
    for (const r of refs) {
      const c = by.get(r.id);
      if (c) { c.count++; c.at = Math.max(c.at, t); if (r.online !== undefined) c.online = r.online; }
      else by.set(r.id, { id: r.id, name: r.name, os: r.os, count: 1, at: t, online: r.online });
    }
  }
  const devices = [...by.values()].sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).map(({ at: _at, ...d }) => d);
  return { all: list.length, cloud, devices };
}

export interface DeviceOption { id: string; name: string; os: string; online?: boolean; /** null = unknown (the list is only partly loaded). */ count: number | null }
/**
 * The filter menu's devices: every paired computer (from the device store, so a computer whose chats are older than the
 * loaded rows is still offered), then devices only the rows know (removed since). Counts come from the loaded rows and
 * are only shown when those are the whole list.
 */
export function deviceOptions(computers: ReadonlyArray<Pick<ComputerNode, "id" | "name" | "os" | "online">> | null, fromRows: DeviceCount[], complete: boolean): DeviceOption[] {
  const rows = new Map(fromRows.map((d) => [d.id, d]));
  const out: DeviceOption[] = (computers ?? []).map((c) => ({ id: c.id, name: c.name, os: c.os, online: c.online, count: complete ? rows.get(c.id)?.count ?? 0 : null }));
  const seen = new Set(out.map((d) => d.id));
  for (const d of fromRows) if (!seen.has(d.id)) out.push({ id: d.id, name: d.name, os: d.os, online: d.online, count: complete ? d.count : null });
  return out;
}

/**
 * The rows for a device filter: the server's answer for that device (it sees every chat, not only the loaded page) with
 * the loaded rows laid over it by id (they carry the live run state, titles and previews), plus loaded rows that match
 * but are newer than the server's answer. Newest first. `server` null = not loaded yet: the loaded rows alone.
 */
export function mergeFiltered<S extends Pick<Session, "id" | "devices" | "origin"> & SessionLike>(server: S[] | null, loaded: S[], f: DeviceFilter): S[] {
  const local = filterByDevice(loaded, f);
  if (!server || f === "all") return local;
  const byId = new Map(loaded.map((s) => [s.id, s]));
  const ids = new Set(server.map((s) => s.id));
  const merged = [...local.filter((s) => !ids.has(s.id)), ...server.map((s) => (byId.has(s.id) ? { ...s, ...byId.get(s.id)! } : s))];
  return merged.map((s, i) => ({ s, i, t: sessionTime(s) })).sort((a, b) => b.t - a.t || a.i - b.i).map((x) => x.s);
}

/** Chats matching the device filter. An unknown device id (a filter left from a removed device) shows all. */
export function filterByDevice<S extends Pick<Session, "devices" | "origin">>(list: S[], f: DeviceFilter): S[] {
  if (f === "all") return list;
  if (f === "cloud") return list.filter((s) => sessionDeviceRefs(s).length === 0);
  return list.filter((s) => sessionDeviceRefs(s).some((d) => d.id === f));
}

export interface DeviceGroup<S> { key: string; label: string; os: string | null; cloud: boolean; items: S[] }
/** Chats grouped by device, newest activity first inside and across groups. A chat that used two computers is listed
 *  under both (it really ran on both). Chats with no device go under "cloud" (`cloudLabel`). */
export function groupByDevice<S extends Pick<Session, "devices" | "origin"> & SessionLike>(list: S[], cloudLabel: string): DeviceGroup<S>[] {
  const sorted = list.map((s, i) => ({ s, i, t: sessionTime(s) })).sort((a, b) => b.t - a.t || a.i - b.i);
  const groups = new Map<string, DeviceGroup<S> & { at: number }>();
  for (const { s, t } of sorted) {
    const refs = sessionDeviceRefs(s);
    const keys = refs.length ? refs : [null];
    for (const r of keys) {
      const key = r ? r.id : "cloud";
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { key, label: r ? r.name : cloudLabel, os: r ? r.os : null, cloud: !r, items: [], at: t }));
      g.items.push(s);
    }
  }
  return [...groups.values()].sort((a, b) => b.at - a.at).map(({ at: _at, ...g }) => g);
}

/* ---------------- per-viewer sidebar prefs ---------------- */

export interface ChatListPrefs { filter: DeviceFilter; group: GroupBy }
export const DEFAULT_LIST_PREFS: ChatListPrefs = { filter: "all", group: "date" };
export const listPrefsKey = (userId: string) => `vixi:chats:view:${userId}`;
export function parseListPrefs(raw: string | null): ChatListPrefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<ChatListPrefs> | null;
    return {
      filter: typeof v?.filter === "string" && v.filter ? v.filter : "all",
      group: v?.group === "device" || v?.group === "workspace" ? v.group : "date",
    };
  } catch { return { ...DEFAULT_LIST_PREFS }; }
}

/* ---------------- device picker ---------------- */

/** Paired computers the picker lists (machines only: browsers paired as nodes are not computers here). */
export function pickableComputers(nodes: ComputerNode[] | null): ComputerNode[] {
  return (nodes ?? []).filter((n) => n.computer !== false || osKind(n.os) === "macos").sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

/** The chat's device selection as the pill and the header use it (ids in connect order, the default first). */
export interface DeviceSelection { connected: string[]; defaultId: string | null }
export const EMPTY_SELECTION: DeviceSelection = { connected: [], defaultId: null };

export function toggleDevice(sel: DeviceSelection, id: string, on: boolean): DeviceSelection {
  if (on) {
    if (sel.connected.includes(id)) return sel;
    return { connected: [...sel.connected, id], defaultId: sel.defaultId ?? id };
  }
  const connected = sel.connected.filter((x) => x !== id);
  return { connected, defaultId: sel.defaultId === id ? connected[0] ?? null : sel.defaultId };
}
export function makeDefault(sel: DeviceSelection, id: string): DeviceSelection {
  return { connected: sel.connected.includes(id) ? sel.connected : [...sel.connected, id], defaultId: id };
}
/** Default first, then the others in connect order. */
export function orderedSelection(sel: DeviceSelection): string[] {
  return sel.defaultId && sel.connected.includes(sel.defaultId) ? [sel.defaultId, ...sel.connected.filter((x) => x !== sel.defaultId)] : sel.connected;
}

/* ---------------- live screens ---------------- */

/** A frame-pixel point as percentages of the rendered frame (the frame box keeps the frame's aspect ratio). */
export function pointPct(p: ScreenPoint | null | undefined, f: Pick<ScreenFrame, "w" | "h"> | null | undefined): { left: string; top: string } | null {
  if (!p || !f || f.w <= 0 || f.h <= 0) return null;
  const cl = (v: number) => Math.max(0, Math.min(100, v));
  return { left: `${cl((p.x / f.w) * 100)}%`, top: `${cl((p.y / f.h) * 100)}%` };
}

/** A device's tile state: live (an activity runs), idle, why no picture can come, or "loading" while nobody knows yet. */
export type TileState = "live" | "idle" | "offline" | "unsupported" | "loading";
/** `placeholder`: a tile drawn for a connected device the screens view has not listed yet (still loading, or the read is
 *  being retried): it must not claim "can't show its screen" before the instance has said so. */
export function tileState(d: Pick<ScreenDevice, "online" | "canView" | "activity">, o: { placeholder?: boolean } = {}): TileState {
  if (!d.online) return "offline";
  if (o.placeholder) return "loading";
  if (!d.canView) return "unsupported";
  return d.activity?.state === "running" ? "live" : "idle";
}

/** A watched screen sends a frame at least every second: this long without one and the picture is no longer "live". */
export const FRAME_STALE_MS = 3_000;
export type FrameFreshness = "fresh" | "stale" | "reconnecting";
/** Is the picture on a tile current? `receivedAt` = when its newest frame arrived here (this device's clock). */
export function frameFreshness(o: { receivedAt: number | null | undefined; now: number; stream: "connected" | "reconnecting" | "idle" }): FrameFreshness {
  if (!o.receivedAt) return "fresh"; // no picture yet: the tile shows "Connecting…", there is nothing stale to dim
  if (o.stream === "reconnecting") return "reconnecting";
  return o.now - o.receivedAt > FRAME_STALE_MS ? "stale" : "fresh";
}

/**
 * The device a "Watch live" means (tool cards, the auto-open on a computer step). Names are not unique (two "MacBook Pro"),
 * so they decide last and only when exactly one device has that name: the id wins, then the running step's call id on a
 * screen, then the one computer this chat is working on right now, then the chat's default.
 */
export function resolveLiveDevice(
  target: { id?: string | null; callId?: string | null; name?: string | null } | null,
  o: {
    devices: Pick<ScreenDevice, "deviceId" | "name" | "activity">[];
    computers?: Array<{ id: string; name: string; host_name?: string | null }> | null;
    sessionId: string | null; defaultId?: string | null;
  },
): string | null {
  if (target?.id) return target.id;
  const fallback = o.defaultId ?? o.devices[0]?.deviceId ?? null;
  if (!target) return fallback;
  if (target.callId) {
    const d = o.devices.find((x) => x.activity?.callId === target.callId);
    if (d) return d.deviceId;
  }
  const busy = o.devices.filter((d) => d.activity?.state === "running" && (d.activity.kind === "computer" || d.activity.kind === "browser") && (!o.sessionId || d.activity.sessionId === o.sessionId));
  const name = target.name?.trim().toLowerCase();
  if (name) {
    const ids = new Set<string>([
      ...o.devices.filter((d) => d.name.toLowerCase() === name).map((d) => d.deviceId),
      ...(o.computers ?? []).filter((c) => c.name.toLowerCase() === name || c.host_name?.toLowerCase() === name).map((c) => c.id),
    ]);
    if (ids.size === 1) return [...ids][0]!;
    const named = busy.filter((d) => ids.has(d.deviceId));
    if (named.length === 1) return named[0]!.deviceId;
  }
  return busy.length === 1 ? busy[0]!.deviceId : fallback;
}

/** A computer Vixi used in the last 10 minutes still shows in the Live list. */
export const COMPUTER_LINGER_MS = 8_000;
/** The Live list never renders more than this many screens (the oldest drop off; frames are only asked for the expanded one anyway). */
export const MAX_LIVE_SCREENS = 24;

/** A screen that is a whole computer (not one browser tab). */
export function isComputerScreen(d: Pick<ScreenDevice, "kind" | "browser">): boolean {
  return !isBrowserScreen(d);
}

/** When Vixi last did something on this screen (ms), 0 when never. */
export function screenActivityAt(d: Pick<ScreenDevice, "activity" | "lastActivityAt">): number {
  const a = d.activity;
  return Math.max(d.lastActivityAt ?? 0, a ? (a.endedAt ?? a.startedAt ?? 0) : 0);
}

/** Newest first: the step running now, then by last activity (newest on top), ties by name. Never mutates. */
export function sortLiveScreens<T extends Pick<ScreenDevice, "name" | "activity" | "lastActivityAt">>(list: readonly T[]): T[] {
  const run = (d: T) => (d.activity?.state === "running" ? 1 : 0);
  return [...list].sort((a, b) => run(b) - run(a) || screenActivityAt(b) - screenActivityAt(a) || a.name.localeCompare(b.name));
}

/**
 * What the Live list shows, newest on top. Every browser tab is listed. A computer is listed while Vixi works on it (a computer step is
 * running, plus a few seconds after the last one) and afterwards for as long as its last picture is held (`has`): the desktop is never
 * streamed or shown for its own sake, but once Vixi used it the tile stays with that last view and its options (Show app, Take over).
 */
export function liveScreens<T extends Pick<ScreenDevice, "deviceId" | "name" | "activity" | "lastActivityAt" | "kind" | "browser">>(
  devices: readonly T[], o: { now: number; has?: (id: string) => boolean; keep?: (id: string) => boolean; fallbackAll?: boolean },
): T[] {
  const used = (d: T) => isBrowserScreen(d) || d.activity?.state === "running" || (screenActivityAt(d) > 0 && o.now - screenActivityAt(d) <= COMPUTER_LINGER_MS) || !!o.has?.(d.deviceId);
  return sortLiveScreens(devices.filter(used)).slice(0, MAX_LIVE_SCREENS);
}

/** The device whose tile is open in the list: the person's pick when it is still listed, else the newest (the first). */
export function expandedScreen(ids: readonly string[], chosen: string | null | undefined): string | null {
  return chosen && ids.includes(chosen) ? chosen : ids[0] ?? null;
}

/** The device ids that should get frames: only tiles on screen (focused, or the whole grid; on a phone the page shown). */
export function watchedDevices(o: { open: boolean; devices: Pick<ScreenDevice, "deviceId" | "online" | "canView">[]; focus: string | null; pager: boolean; page: string | null }): string[] {
  if (!o.open) return [];
  const can = o.devices.filter((d) => d.online && d.canView).map((d) => d.deviceId);
  if (o.pager) return o.page && can.includes(o.page) ? [o.page] : [];
  if (o.focus) return can.includes(o.focus) ? [o.focus] : [];
  return can;
}

/**
 * Whether screen frames are requested at all (QA #66: each frame runs a capture on the Mac). Only while the page is on
 * screen, and either a run is going in this chat or you focused a device tile yourself. A finished run with its card
 * still open asks for nothing. Window focus does not count: watching Vixi work from a window beside the one you type in
 * (or while Vixi drives this Mac and takes focus away) must keep the picture live.
 */
export function framesWanted(o: { runActive: boolean; pinned: boolean; visible: boolean }): boolean {
  return o.visible && (o.runActive || o.pinned);
}

/** The newest computer step running in this chat's live turn (auto-open + focus), or null. */
export function runningComputerCall(messages: Array<{ role: string; status?: string; tools: Array<{ id: string; name: string; status: string; args: Record<string, unknown> | null }> }>): { id: string; node: string | null } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant" || m.status !== "streaming") continue;
    for (let k = m.tools.length - 1; k >= 0; k--) {
      const c = m.tools[k]!;
      if (c.status === "running" && c.name === "computer_use") return { id: c.id, node: typeof c.args?.node === "string" ? c.args.node : null };
    }
  }
  return null;
}

/* ---------------- the agent's hand on a screen (cursor animation + the words next to it) ---------------- */

export type CursorAction = "click" | "type" | "scroll" | "drag" | "move";

/** What the agent's hand is doing right now, from the running step's tool: `computer.click`, `computer.type_text`,
 *  `browser.click`, `browser.scroll`, … Null when nothing runs (a finished step is not animated). */
export function cursorAction(a: ScreenDevice["activity"] | null | undefined): CursorAction | null {
  if (!a || a.state !== "running") return null;
  if (a.kind !== "computer" && a.kind !== "browser") return null;
  const t = a.tool.toLowerCase().replace(/^(user_)?browser[._]/, "");
  if (a.kind === "browser") {
    if (/^(click|select|upload|activate|close)$/.test(t)) return "click";
    if (/^(type|press|paste)$/.test(t)) return "type";
    if (t === "scroll") return "scroll";
    if (t === "drag") return "drag";
    return "move"; // hover, navigate, open, reading the page: the cursor stays and the words say what happens
  }
  if (/click|tap|press_button|invoke_menu|menu/.test(t)) return "click";
  if (/type|paste|set_value|press_key|hotkey|key/.test(t)) return "type";
  if (/scroll/.test(t)) return "scroll";
  if (/drag|stroke/.test(t)) return "drag";
  return "move";
}

/** The node's own step verb ("Clicking", "Typing", …) → the cursor animation. */
export function verbAction(v: string | null | undefined): CursorAction | null {
  if (!v) return null;
  if (/click|menu|open|tap|choos/i.test(v)) return "click";
  if (/typ|key|press|enter/i.test(v)) return "type";
  if (/scroll/i.test(v)) return "scroll";
  if (/drag|draw/i.test(v)) return "drag";
  return "move";
}

/* ---- the preview cursor's behaviour (the same model as the in-page AI cursor: overlay.ts / vixi_overlay.js) ----
 * It RESTS in the bottom-right corner of the picture with a status label while Vixi works; a mouse action (click, double click, right
 * click, hover, drag) glides it to the target and, CURSOR_BACK_MS after the step, back to rest; a step that runs past CURSOR_STILL_MS says
 * "Still working…"; CURSOR_FADE_MS after the last step it is gone. */
export const CURSOR_BACK_MS = 600;
export const CURSOR_FADE_MS = 3000;
export const CURSOR_STILL_MS = 4000;
const REST_INSET = 24;   // px (of the real screen / page) from the edge to the arrow's far corner
const REST_REACH = 18;   // the arrow's body reaches this far right of / below its tip

export type MouseKind = "click" | "dblclick" | "rightclick" | "hover" | "drag";

/** The mouse action of a step (null for looking, typing, scrolling, keys: those are a status at rest). From the tool and the
 *  server's words ("Double-clicking", "Right-clicking"). */
export function mouseKind(tool: string | null | undefined, title: string | null | undefined): MouseKind | null {
  const t = (tool ?? "").toLowerCase().replace(/^(user_)?browser[._]/, "").replace(/^computer[._]/, "");
  const w = (title ?? "").trim();
  if (/^double[_-]?click$/.test(t) || (/^click$/.test(t) && /^Double-click/i.test(w))) return "dblclick";
  if (/^right[_-]?click$/.test(t) || (/^click$/.test(t) && /^Right-click/i.test(w))) return "rightclick";
  if (/^(click|select|tap|press_button)$/.test(t)) return "click";
  if (t === "hover") return "hover";
  if (/^(drag|stroke)$/.test(t)) return "drag";
  return null;
}
/** The same from a node's step verb on a computer screen ("Clicking", "Double-clicking", "Dragging"). */
export function mouseKindOfVerb(v: string | null | undefined): MouseKind | null {
  if (!v) return null;
  if (/double/i.test(v)) return "dblclick";
  if (/right/i.test(v)) return "rightclick";
  if (/click|tap/i.test(v)) return "click";
  if (/hover/i.test(v)) return "hover";
  if (/drag|draw/i.test(v)) return "drag";
  return null;
}

/** The resting spot in frame px: the bottom-right corner, inset 24 px of the real screen or page (`index` stacks several agents upward). */
export function restPoint(f: Pick<ScreenFrame, "w" | "h"> & { screenW?: number; viewport?: { w: number; h: number } }, index = 0): ScreenPoint {
  const real = f.viewport?.w || f.screenW || f.w;
  const k = f.w / real;
  return { x: Math.max(0, f.w - (REST_INSET + REST_REACH) * k), y: Math.max(0, f.h - (REST_INSET + REST_REACH + index * 34) * k) };
}

export interface CursorView {
  /** `rest`: the corner with a status; `target`: on what a mouse action touches. */
  mode: "rest" | "target";
  at: ScreenPoint;
  /** The step's words (never typed text), "Still working…" past 4 s, "Working…" back at rest after a mouse action. */
  label: string;
  /** The animation: the step's own (typing dots, scroll chevron, press), null when only the words show. */
  action: CursorAction | null;
  mouse: MouseKind | null;
}

/**
 * What the preview's agent cursor shows `now` for one step, or null when it is hidden (no step, or 3 s after the last one ended).
 * `target` is where the step's mouse action lands (frame px), when known. Pure: tile.tsx re-renders it at each boundary.
 */
export function cursorView(o: {
  activity: ScreenDevice["activity"] | null | undefined; frame: Pick<ScreenFrame, "w" | "h"> & { screenW?: number; viewport?: { w: number; h: number } };
  target: ScreenPoint | null; now: number; stillLabel: string; workingLabel: string; verb?: string | null; busy?: boolean; index?: number; title?: string;
}): CursorView | null {
  const a = o.activity;
  const running = o.verb !== undefined ? !!o.busy : a?.state === "running";
  const title = o.title ?? a?.title ?? "";
  if (!running && !a) return null;
  if (!title && !o.verb) return null;
  const startedAt = a?.startedAt ?? o.now;
  const endedAt = !running ? (a?.endedAt ?? a?.startedAt ?? o.now) : null;
  const since = endedAt == null ? 0 : o.now - endedAt;
  if (endedAt != null && since > CURSOR_FADE_MS) return null;
  const mouse = o.verb !== undefined ? mouseKindOfVerb(o.verb) : a ? mouseKind(a.tool, a.title) : null;
  const rest = restPoint(o.frame, o.index ?? 0);
  if (mouse && o.target && (running || since < CURSOR_BACK_MS)) {
    return { mode: "target", at: o.target, label: title, mouse, action: mouse === "hover" ? "move" : mouse === "drag" ? "drag" : "click" };
  }
  const longRun = running && o.now - startedAt >= CURSOR_STILL_MS && !/^Waiting/i.test(title);
  const action = o.verb !== undefined ? (running ? verbAction(o.verb) : null) : running && a ? cursorAction(a) : null;
  return { mode: "rest", at: rest, mouse, action: action === "click" || action === "drag" ? null : action,
    label: longRun ? o.stillLabel : mouse && !running ? o.workingLabel : title || o.workingLabel };
}
/** Ms until the cursor's view next changes (the return to rest, "Still working…", the fade); null when nothing is pending. */
export function cursorNextChange(a: ScreenDevice["activity"] | null | undefined, now: number): number | null {
  if (!a) return null;
  const marks = a.state === "running" ? [a.startedAt + CURSOR_STILL_MS] : [(a.endedAt ?? a.startedAt) + CURSOR_BACK_MS, (a.endedAt ?? a.startedAt) + CURSOR_FADE_MS + 1];
  const next = marks.filter((m) => m > now).sort((x, y) => x - y)[0];
  return next === undefined ? null : next - now;
}

/**
 * The words next to the agent's cursor: "Vixi · Clicking “Sign in”". The step's own title while it runs and for the few
 * seconds it lingers after (the cursor stays where it was; only the animation stops); plain "Vixi" between steps.
 */
export function cursorLabel(agent: string, activity: ScreenDevice["activity"] | null | undefined): string {
  if (!activity || (activity.kind !== "computer" && activity.kind !== "browser") || !activity.title) return agent;
  return `${agent} · ${activity.title}`;
}

/** A browser screen (frames are one browser's tab, not a whole display). */
export function isBrowserScreen(d: Pick<ScreenDevice, "kind" | "browser">): boolean {
  return d.kind === "browser" || !!d.browser;
}

/** Viewport CSS px → frame px (the picture may be smaller than the viewport it shows). */
export function viewportToFrame(p: ScreenPoint, viewport: { w: number; h: number }, frame: { w: number; h: number }): ScreenPoint | null {
  if (viewport.w <= 0 || viewport.h <= 0) return null;
  return { x: (p.x * frame.w) / viewport.w, y: (p.y * frame.h) / viewport.h };
}

/** A pointer position inside the shown picture as fractions (0..1) of it, or null outside it. */
export function steerFraction(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { fx: number; fy: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const fx = (clientX - rect.left) / rect.width, fy = (clientY - rect.top) / rect.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  return { fx: Math.round(fx * 10000) / 10000, fy: Math.round(fy * 10000) / 10000 };
}

/** A wheel event → CSS px to scroll the page (lines and pages become px; one call stays within what the tool accepts). */
export function wheelScroll(e: { deltaX: number; deltaY: number; deltaMode?: number }): { dx: number; dy: number } {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 600 : 1;
  const cl = (v: number) => Math.max(-5000, Math.min(5000, Math.round(v * k)));
  return { dx: cl(e.deltaX), dy: cl(e.deltaY) };
}

const SPECIAL_KEYS = new Set(["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
/** A key press in the steered picture → what to send: printable characters are text, named keys and shortcuts are key presses. */
export function keyInput(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }): ScreenInput | null {
  const { key } = e;
  if (e.metaKey || e.ctrlKey) {
    if (key.length !== 1 && !SPECIAL_KEYS.has(key)) return null;
    return { type: "key", key: `${e.metaKey ? "Meta+" : ""}${e.ctrlKey ? "Ctrl+" : ""}${e.shiftKey ? "Shift+" : ""}${key.length === 1 ? key.toLowerCase() : key}` };
  }
  if (SPECIAL_KEYS.has(key)) return { type: "key", key: `${e.shiftKey && key === "Tab" ? "Shift+" : ""}${key}` };
  if (key.length === 1) return { type: "text", text: key };
  return null;
}

/** The newest own-browser step (`user_browser_*`) running in this chat's live turn, or null (the Live pane then shows that browser). */
export function runningBrowserCall(messages: Array<{ role: string; status?: string; tools: Array<{ id: string; name: string; status: string }> }>): { id: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant" || m.status !== "streaming") continue;
    for (let k = m.tools.length - 1; k >= 0; k--) {
      const c = m.tools[k]!;
      if (c.status === "running" && /^user_browser_/.test(c.name) && c.name !== "user_browser_tabs") return { id: c.id };
    }
  }
  return null;
}

/** The browser screen Vixi is working in for this chat right now (the focused/default tile while it runs), or null. */
export function activeBrowserScreen(devices: ScreenDevice[], sessionId: string | null): ScreenDevice | null {
  const mine = devices.filter((d) => isBrowserScreen(d) && d.activity?.kind === "browser" && (!sessionId || d.activity.sessionId === sessionId));
  return mine.find((d) => d.activity?.state === "running") ?? null;
}
