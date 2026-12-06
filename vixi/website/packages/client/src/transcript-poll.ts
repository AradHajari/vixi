// The browsing poll during a live turn: while Vixi uses a browser, the stored transcript is re-read so screenshots show
// during the run. Pure rules shared by the web chat (packages/ui) and the mobile app, so they are testable without a hook.
import { isBrowserTool } from "./browser-dock";

/** How often the poll ticks (ms). */
export const TRANSCRIPT_POLL_MS = 2500;
/** The newest rows only: one agentic turn fits, so mergeTranscript still finds this turn's user row in the page. */
export const TRANSCRIPT_POLL_LIMIT = 200;

/**
 * The page size for the next tick. A turn longer than the page (many browser steps) pushes its user row out of it and
 * mergeTranscript would then never merge again: once a page comes back with older rows and no user row at all, the poll
 * reads the instance's default page (undefined = no limit sent) for the rest of the turn.
 */
export function nextPollLimit(limit: number | undefined, page: { rows: ReadonlyArray<{ role?: unknown }>; more: boolean }): number | undefined {
  return limit !== undefined && page.more && !page.rows.some((r) => r.role === "user") ? undefined : limit;
}

/** Browsing follows the latest tool: on with a browser tool, off again when the turn moves on to any other tool. */
export function browsingAfter(browsing: boolean, e: { type: string; name?: unknown }): boolean {
  return e.type === "tool.started" ? typeof e.name === "string" && isBrowserTool(e.name) : browsing;
}

/**
 * A tick fetches only while browsing, with nothing in flight, the turn alive and the app on screen. `appState`: the
 * mobile AppState, or on the web "active" while the document is visible (anything else skips the tick).
 */
export const transcriptPollDue = (s: { browsing: boolean; inFlight: boolean; aborted: boolean; appState: string | null | undefined }): boolean =>
  s.browsing && !s.inFlight && !s.aborted && s.appState === "active";

/** The web's `appState` for transcriptPollDue: hidden tabs do not poll. */
export const documentAppState = (doc: { visibilityState?: string; hidden?: boolean } | undefined): "active" | "background" =>
  !doc || (!doc.hidden && doc.visibilityState !== "hidden") ? "active" : "background";
