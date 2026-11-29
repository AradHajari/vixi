// Touch → browser input for the docked live-browser pane (docs/BROWSER-VIEW.md). Pure so it runs under vitest's node environment;
// the shared pane logic (tabs, cursor, stream) lives in @hermes/client/browser.
import { scaleToFrame, type BrowserInput } from "@hermes/client";

type Box = { width: number; height: number };
type Frame = { w: number; h: number };

/** Movement under this many points is a tap; over it, a drag that scrolls. */
export const TAP_SLOP = 8;
/** Scroll input is sent at most this often while dragging. */
export const SCROLL_EVERY_MS = 90;

export function classifyGesture(dx: number, dy: number): "tap" | "scroll" {
  return Math.hypot(dx, dy) <= TAP_SLOP ? "tap" : "scroll";
}

export function tapInput(tab: string, at: { x: number; y: number }, box: Box, frame: Frame): BrowserInput | null {
  const g = scaleToFrame({ offsetX: at.x, offsetY: at.y }, box, frame);
  return g ? { tab, type: "click", x: g.x, y: g.y, w: g.w, h: g.h, button: "left" } : null;
}

/** A finger drag (up = negative dy) becomes a wheel scroll in page pixels: dragging up reads further down the page. */
export function scrollInput(tab: string, at: { x: number; y: number }, box: Box, frame: Frame, drag: { dx: number; dy: number }): BrowserInput | null {
  const g = scaleToFrame({ offsetX: at.x, offsetY: at.y }, box, frame);
  if (!g) return null;
  const dx = Math.round(-drag.dx * (frame.w / box.width)) || 0, dy = Math.round(-drag.dy * (frame.h / box.height)) || 0;   // `|| 0` drops -0
  return dx || dy ? { tab, type: "scroll", x: g.x, y: g.y, w: g.w, h: g.h, dx, dy } : null;
}

/**
 * The phone keyboard edits a local field; what changed becomes page input. Appended characters are `text`, removed ones
 * are Backspace presses, a replaced tail is both. Enter is sent by the keyboard's submit key, not through here.
 */
export function typedInputs(tab: string, prev: string, next: string): BrowserInput[] {
  let i = 0;
  while (i < prev.length && i < next.length && prev[i] === next[i]) i++;
  const out: BrowserInput[] = [];
  for (let n = prev.length - i; n > 0; n--) out.push({ tab, type: "key", key: "Backspace" });
  const added = next.slice(i);
  if (added) out.push({ tab, type: "text", text: added });
  return out;
}

export function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  return m?.[1] ?? url;
}

/** The dock shows its start-up spinner only while a browser step runs and no tab has appeared yet. */
export const dockStarting = (starting: boolean, tabCount: number) => starting && tabCount === 0;

/** The live dock owns the browser while it is open, has tabs, or a cloud step is starting; the history sheet is for older runs. */
export const hasLiveBrowser = (open: boolean, tabCount: number, starting: boolean) => open || tabCount > 0 || starting;

/** The history sheet draws a page only when a step has a picture or one is being waited on; otherwise it says pictures weren't kept. */
export const sheetShowsPage = (pictures: number, waiting: boolean) => pictures > 0 || waiting;
