// Live screens of the user's paired computers (docs/SCREEN-VIEW.md, contract docs/handoffs/devices-live-contract.md §D).
// Pixels are ephemeral: never stored in chat history.
import { z } from "zod";

/** Base64 JPEG cap per frame (the node sends ≤ 1280 px wide, ≤ 850 KB base64). */
export const SCREEN_MAX_FRAME_B64 = 2_000_000;
export const SCREEN_MAX_DEVICES = 64;
/** Devices one stream may ask frames for. */
export const SCREEN_MAX_WATCH = 8;

const finite = z.number().finite();
const point = z.object({ x: finite, y: finite });

export const ScreenActivity = z.object({
  sessionId: z.string().max(200),
  callId: z.string().max(200),
  /** The hands tool: `terminal`, `file.read`, `computer.click`, … */
  tool: z.string().max(200),
  kind: z.enum(["computer", "terminal", "files", "browser"]),
  /** `Clicking "Send" in Mail`, `$ npm test`, `Reading ~/x.txt`. Never typed text. */
  title: z.string().max(300),
  detail: z.string().max(1000).nullable(),
  app: z.string().max(200).nullable(),
  state: z.enum(["running", "done", "failed"]),
  startedAt: finite,
  endedAt: finite.nullable(),
});
export type ScreenActivity = z.infer<typeof ScreenActivity>;

/** Why a browser screen keeps showing its last picture. Only `background` exists today; readers treat unknown values as "not paused". */
export const ScreenPaused = z.enum(["background"]);
export type ScreenPaused = z.infer<typeof ScreenPaused>;

/** A screen that is one TAB of a browser Vixi works in (not a whole display): the frames show that tab. Device id `<nodeId>:browser:<kind>:<tab>`. */
export const ScreenBrowser = z.object({
  /** `chrome` (the extension), `vixi-chrome` (Vixi's own Chrome window), `safari`, `edge`, … */
  kind: z.string().max(40),
  /** The paired node that drives it (the extension's device, or the Mac running the node). */
  nodeId: z.string().max(128),
  /** The tab Vixi drives (the frames are of this tab), when known. */
  tab: z.string().max(80).nullable(),
  title: z.string().max(300).nullable(),
  url: z.string().max(2000).nullable(),
  /** The user took this browser over from the preview: Vixi's browser tools wait, the user's clicks and keys are sent to the tab. */
  takenOver: z.boolean(),
});
export type ScreenBrowser = z.infer<typeof ScreenBrowser>;

export const ScreenDevice = z.object({
  deviceId: z.string().min(1).max(128),
  name: z.string().max(200),
  os: z.string().max(40),
  online: z.boolean(),
  /** The node advertises `screen.view` (computer control on, live view not turned off, a desktop session). */
  canView: z.boolean(),
  /** Chats connected to this device (session_devices) plus chats that recently worked on it. */
  sessions: z.array(z.string().max(200)).max(200),
  /** Newest activity on this device (any chat). */
  activity: ScreenActivity.nullable(),
  lastActivityAt: finite.nullable(),
  /** Why the newest frame failed (`screen_view_off`, `device_offline`, `unsupported`, `capture_failed`, …); null after a good frame. */
  error: z.string().max(60).nullable().optional(),
  /** `browser`: this screen is one tab of a browser (frames are of that tab, `browser` says which). `computer`: a paired computer's whole
   *  screen (older instances omit `kind` for computers). The list is sorted newest activity first (`lastActivityAt`; none = last). */
  kind: z.enum(["computer", "browser"]).optional(),
  browser: ScreenBrowser.optional(),
  /** A computer's screen while Vixi uses it: the app it last worked in, and whether the user took it over (Vixi's computer tools wait;
   *  the person works on that computer themselves, there is no remote control from the preview). */
  computer: z.object({ takenOver: z.boolean(), app: z.string().max(200).nullable() }).optional().catch(undefined),
  /** Browser screens: why no new pictures arrive although the screen is fine. `background` = Vixi's tab is not the selected tab of its
   *  Safari window (Safari refuses to photograph background tabs); the last picture stays and the preview resumes by itself. */
  paused: ScreenPaused.optional().catch(undefined),
});
export type ScreenDevice = z.infer<typeof ScreenDevice>;

export const ScreensView = z.object({
  version: z.literal(1),
  seq: z.number().int().min(0),
  devices: z.array(ScreenDevice).max(SCREEN_MAX_DEVICES),
}).refine((v) => new Set(v.devices.map((d) => d.deviceId)).size === v.devices.length, "duplicate device ids");
export type ScreensView = z.infer<typeof ScreensView>;

export const ScreenFrame = z.object({
  deviceId: z.string().min(1).max(128),
  /** Increases per device (per instance process). */
  id: z.number().int().min(0),
  /** Frame size in px. */
  w: finite.positive(),
  h: finite.positive(),
  /** Screen size in points (cursor positions are already scaled into frame px). */
  screenW: finite.positive(),
  screenH: finite.positive(),
  at: finite,
  data: z.string().max(SCREEN_MAX_FRAME_B64).regex(/^[A-Za-z0-9+/]*={0,2}$/, "base64"),
  /** The real mouse pointer, frame px. */
  cursor: point.nullable(),
  /** Vixi's agent cursor, frame px (null when hidden or unknown). */
  agentCursor: point.nullable(),
  /** Every agent hand on this screen (several agents can work at once: "Vixi", "Vixi 2"), frame px, with what each is doing. */
  agents: z.array(point.extend({ label: z.string().max(24), verb: z.string().max(32).nullable(), busy: z.boolean() })).max(8).optional(),
  /** Browser frames: the size of the page viewport in CSS px that the picture shows (cursor positions are already in frame px;
   *  a steering click is sent as a fraction of the picture, so it never needs this). */
  viewport: z.object({ w: finite.positive(), h: finite.positive() }).optional(),
  /** Browser frames: the page's own AI cursor is already drawn in the picture (it follows the same rest / glide / return model), so the
   *  preview draws none on top. */
  cursorInFrame: z.boolean().optional(),
  /** This is the last good picture, re-sent once because the tab went to the background (see ScreenDevice.paused); the next live frame has no `paused`. */
  paused: ScreenPaused.optional().catch(undefined),
});
export type ScreenFrame = z.infer<typeof ScreenFrame>;

/** Error codes of /hermes-cloud/screens/*. */
export type ScreenErrorCode = "not_found" | "device_offline" | "screen_view_off" | "unsupported" | "capture_failed"
  /** Browser screens: the node may not capture windows until the user allows Screen Recording (never falls back to the whole display). */
  | "screen_recording_denied"
  /** Computer tiles: only `activate` ("Open": show the app Vixi used) is accepted; no remote mouse or keyboard. */
  | "not_supported"
  /** Computer `activate` with no app Vixi has used that could be opened. */
  | "no_app";

export const EMPTY_SCREENS_VIEW: ScreensView = { version: 1, seq: 0, devices: [] };

/** Throws on anything off-contract; the result only contains contract fields. */
export function parseScreensView(value: unknown): ScreensView {
  return ScreensView.parse(value);
}
export function parseScreenFrame(value: unknown): ScreenFrame {
  return ScreenFrame.parse(value);
}

/**
 * An older `view` must not replace a newer one. seq only grows within one instance process (a restart starts at 0 again), so
 * pass `prev` = EMPTY_SCREENS_VIEW after a stream reconnect.
 */
export function mergeScreensView(prev: ScreensView, next: ScreensView): ScreensView {
  return next.seq < prev.seq ? prev : next;
}
/** Frames never regress per device. */
export function mergeScreenFrame(prev: ScreenFrame | undefined, next: ScreenFrame): ScreenFrame {
  return prev && next.id < prev.id && next.at <= prev.at ? prev : next;
}

/** The preview's steering input (browser screens, after a takeover): positions are fractions (0..1) of the picture. */
export const ScreenInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), fx: z.number().min(0).max(1), fy: z.number().min(0).max(1), button: z.enum(["left", "right"]).optional(), double: z.boolean().optional() }),
  z.object({ type: z.literal("scroll"), dx: z.number().min(-5000).max(5000).optional(), dy: z.number().min(-5000).max(5000).optional() }),
  z.object({ type: z.literal("text"), text: z.string().min(1).max(2000) }),
  z.object({ type: z.literal("key"), key: z.string().min(1).max(30) }),
  /** "Open page": bring the tab Vixi worked in to the front of the person's own browser (no takeover needed). */
  z.object({ type: z.literal("activate") }),
  z.object({ type: z.literal("navigate"), url: z.string().min(1).max(2000).optional(), action: z.enum(["back", "forward", "reload"]).optional() }),
]);
export type ScreenInput = z.infer<typeof ScreenInput>;

export type ScreenActivityKind = ScreenActivity["kind"];
export interface ScreenPoint { x: number; y: number }
