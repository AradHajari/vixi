// Logic behind the docked live-browser pane (docs/BROWSER-VIEW.md). Pure so it runs under vitest's node environment.
import { browserActionWord, type BrowserInput, type BrowserPointer, type BrowserTab, type BrowserView } from "@hermes/protocol";

/** Tool names that drive the cloud browser (upstream browser_* / browser_exec, and the handoff tool). */
export function isBrowserTool(name: string): boolean {
  return /^(user_)?browser_|^browser_exec$/.test(name.toLowerCase().split("__").pop() ?? "");
}

/**
 * Whether the agent is working for the live-browser pane: this device's composer stream, or a turn "Send now" moved to the
 * background (QA-019, patch p19). The composer is free then (`streaming` false) but the turn keeps driving the browser, so
 * the pane must still stream, open on a tab that has not appeared yet and show the tab as working, not "yours to use".
 */
export function browserTurnLive(streaming: boolean, messages: ReadonlyArray<{ role: string; status?: string; background?: unknown }>): boolean {
  return streaming || messages.some((m) => m.role === "assistant" && m.status === "streaming" && !!m.background);
}

/** The pointer is only worth showing while the agent is working or just was. */
export const CURSOR_IDLE_MS = 20_000;
/** The pane closes this long after the last tab is gone. */
export const AUTO_CLOSE_MS = 4_000;

export type DockPref = "auto" | "open" | "closed";

/** A tab as the pane knows it: `closed` = the agent closed it; its last frame stays until the user dismisses it. */
export type DockTab = BrowserTab & { closed?: boolean };

/** Merges the instance's tabs into what the pane already knows; tabs that vanished are kept as closed. */
export function mergeClosed(known: DockTab[], next: BrowserTab[]): DockTab[] {
  const live = new Set(next.map((t) => t.id));
  const gone = known.filter((t) => !live.has(t.id)).map((t): DockTab => (t.closed ? t : { ...t, closed: true, busy: false, loading: false, handoff: null, active: false }));
  return [...next, ...gone];
}

/** Tabs the user has not dismissed here, newest activity first within each handoff group (handoffs lead). */
export function visibleTabs<T extends BrowserTab>(tabs: T[], dismissed: ReadonlySet<string>): T[] {
  return tabs.filter((t) => !dismissed.has(t.id))
    .sort((a, b) => Number(!!b.handoff) - Number(!!a.handoff) || a.lastActivityAt - b.lastActivityAt);
}

/**
 * Whether the pane is shown. Auto: it opens with the first tab (or as soon as a cloud browser tool starts: `starting`) and stays while any tab is left; `closed` is the user's collapse and wins until a *new* handoff needs them (see `needsAttention`).
 */
export function dockOpen(pref: DockPref, tabCount: number, starting = false): boolean {
  if (pref === "closed") return false;
  if (pref === "open") return true;
  return tabCount > 0 || starting;
}

/** Handoff tab ids the user has not seen yet (a collapsed pane re-opens for these). */
export function needsAttention(tabs: DockTab[], seen: ReadonlySet<string>): string[] {
  return tabs.filter((t) => t.handoff && !seen.has(`${t.id}:${t.handoff.at}`)).map((t) => t.id);
}

/** Which tab is in front: the user's pick, else a handoff tab, else the agent's active tab, else the newest. */
export function pickActive<T extends BrowserTab>(tabs: T[], picked: string | null): T | null {
  if (!tabs.length) return null;
  return tabs.find((t) => t.id === picked)
    ?? tabs.find((t) => t.handoff)
    ?? tabs.find((t) => t.active && !(t as DockTab).closed)
    ?? [...tabs].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0]!;
}

/** Up to two tabs on screen: the front tab plus, in split mode, the most recently used other one. */
export function shownTabs<T extends BrowserTab>(tabs: T[], front: T | null, split: boolean): T[] {
  if (!front) return [];
  if (!split) return [front];
  const other = tabs.filter((t) => t.id !== front.id).sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
  return other ? [front, other] : [front];
}

export type TabStatus = "working" | "waiting" | "finished" | "closed" | "idle";
/** `waiting` = left open for the user; `working` = the agent is acting in it (the instance's `busy`) or it is loading. */
export function tabStatus(t: DockTab, streaming: boolean): TabStatus {
  if (t.closed) return "closed";
  if (t.handoff) return "waiting";
  if (t.busy || (streaming && t.loading)) return "working";
  return streaming ? "idle" : "finished";
}
/** The user can drive any open tab the agent is not acting in; a handed-off tab is never busy. */
export function userCanDrive(t: DockTab): boolean {
  return !t.closed && !t.busy;
}

/** Latest agent pointer for a tab, if it is recent enough to draw. */
export function cursorFor(view: BrowserView, tab: DockTab, streaming: boolean, now: number): BrowserPointer | null {
  const p = view.pointer;
  if (!p || p.tab !== tab.id || p.source !== "agent" || tab.closed || tab.handoff) return null;
  return streaming || now - p.at < CURSOR_IDLE_MS ? p : null;
}
export function cursorAction(p: BrowserPointer | null, tab: DockTab): string {
  return tab.loading ? "Loading" : browserActionWord(p?.kind);
}

/** Fraction of the viewport the pointer sits at. */
export function pointerFraction(p: Pick<BrowserPointer, "x" | "y" | "w" | "h">): { x: number; y: number } {
  return { x: Math.min(1, Math.max(0, p.x / p.w)), y: Math.min(1, Math.max(0, p.y / p.h)) };
}

/** One animation step toward the target (frame-rate independent exponential ease). Returns the new position. */
export function easeStep(cur: number, target: number, dtMs: number, tauMs = 65): number {
  const k = 1 - Math.exp(-Math.min(50, Math.max(0, dtMs)) / tauMs);
  const next = cur + (target - cur) * k;
  return Math.abs(target - next) < 0.0005 ? target : next;
}

/** A click/scroll at element coordinates → the frame's w×h space the instance expects. */
export function scaleToFrame(ev: { offsetX: number; offsetY: number }, box: { width: number; height: number }, frame: { w: number; h: number }) {
  if (box.width <= 0 || box.height <= 0) return null;
  return {
    x: Math.round(Math.min(frame.w, Math.max(0, (ev.offsetX / box.width) * frame.w)) * 10) / 10,
    y: Math.round(Math.min(frame.h, Math.max(0, (ev.offsetY / box.height) * frame.h)) * 10) / 10,
    w: frame.w, h: frame.h,
  };
}

/** Printable keys become `text` (so IME/shift states survive); everything else, and chords, are `key`. */
export function keyToInput(tab: string, e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): BrowserInput | null {
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return { tab, type: "text", text: e.key };
  if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead", "Process", "Unidentified"].includes(e.key)) return null;
  const mods = [e.ctrlKey && "Control", e.metaKey && "Meta", e.altKey && "Alt"].filter(Boolean) as string[];
  return { tab, type: "key", key: [...mods, e.key].join("+") };
}
