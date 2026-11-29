// Live view of the agent's cloud browser (docs/BROWSER-VIEW.md). Pixels are ephemeral: never stored in chat history.
import { z } from "zod";

export const BROWSER_MAX_TABS = 32;
export const BROWSER_MAX_POINTER_EVENTS = 32;
/** Base64 JPEG cap per frame (the instance sends ≤ 1024 px wide at modest quality). */
export const BROWSER_MAX_FRAME_B64 = 2_000_000;

const finite = z.number().finite();

export const BrowserTab = z.object({
  id: z.string().min(1).max(128),
  title: z.string().max(500),
  url: z.string().max(4000),
  active: z.boolean(),
  loading: z.boolean(),
  /** The agent acted in this tab within the last ~3 s: the user cannot drive it yet. Never true with a handoff. */
  busy: z.boolean(),
  openedBy: z.enum(["agent", "user"]),
  handoff: z.object({ message: z.string().max(1000), at: finite }).nullable(),
  lastActivityAt: finite,
}).refine((t) => !(t.busy && t.handoff), "a handed-off tab is never busy");
export type BrowserTab = z.infer<typeof BrowserTab>;

export const BrowserPointer = z.object({
  tab: z.string().min(1).max(128),
  x: finite.min(0),
  y: finite.min(0),
  w: finite.positive(),
  h: finite.positive(),
  kind: z.enum(["move", "down", "up"]),
  seq: z.number().int().min(1),
  at: finite,
  source: z.enum(["agent", "user"]),
}).refine((p) => p.x <= p.w && p.y <= p.h, "pointer outside viewport");
export type BrowserPointer = z.infer<typeof BrowserPointer>;

export const BrowserView = z.object({
  version: z.literal(1),
  state: z.enum(["none", "ready"]),
  epoch: z.string().max(64),
  seq: z.number().int().min(0),
  tabs: z.array(BrowserTab).max(BROWSER_MAX_TABS),
  pointer: BrowserPointer.nullable(),
  pointerEvents: z.array(BrowserPointer).max(BROWSER_MAX_POINTER_EVENTS),
}).refine((v) => new Set(v.tabs.map((t) => t.id)).size === v.tabs.length, "duplicate tab ids")
  .refine((v) => v.tabs.filter((t) => t.active).length <= 1, "ambiguous active tab");
export type BrowserView = z.infer<typeof BrowserView>;

export const BrowserFrame = z.object({
  tab: z.string().min(1).max(128),
  id: z.number().int().min(0),
  w: finite.positive(),
  h: finite.positive(),
  at: finite,
  data: z.string().max(BROWSER_MAX_FRAME_B64).regex(/^[A-Za-z0-9+/]*={0,2}$/, "base64"),
});
export type BrowserFrame = z.infer<typeof BrowserFrame>;

export const EMPTY_BROWSER_VIEW: BrowserView = { version: 1, state: "none", epoch: "", seq: 0, tabs: [], pointer: null, pointerEvents: [] };

export type BrowserInput =
  | { tab: string; type: "click"; x: number; y: number; w: number; h: number; button?: "left" | "right" | "middle" }
  | { tab: string; type: "move"; x: number; y: number; w: number; h: number }
  | { tab: string; type: "scroll"; x: number; y: number; w: number; h: number; dx: number; dy: number }
  | { tab: string; type: "key"; key: string }
  | { tab: string; type: "text"; text: string };
/** 409 code of POST /input while the agent is working in the tab. */
export const BROWSER_BUSY_CODE = "agent_busy";

/** Throws on anything off-contract; the result only contains contract fields (never forwards unexpected upstream data). */
export function parseBrowserView(value: unknown): BrowserView {
  return BrowserView.parse(value);
}
export function parseBrowserFrame(value: unknown): BrowserFrame {
  return BrowserFrame.parse(value);
}

/** An older `view` (same epoch, lower seq) must not replace a newer one. Frames never regress per tab (see mergeBrowserFrame). */
export function mergeBrowserView(prev: BrowserView, next: BrowserView): BrowserView {
  return prev.epoch === next.epoch && next.seq < prev.seq ? prev : next;
}
export function mergeBrowserFrame(prev: BrowserFrame | undefined, next: BrowserFrame): BrowserFrame {
  return prev && next.id < prev.id && next.at <= prev.at ? prev : next;
}

/** Fixed vocabulary only: never display typed values, URLs or page text next to the cursor. */
export function browserActionWord(kind: BrowserPointer["kind"] | null | undefined): string {
  return kind === "down" ? "Clicking" : kind === "move" ? "Moving" : "";
}
