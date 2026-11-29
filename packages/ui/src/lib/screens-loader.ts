// The first read of a chat's live screens, and the rule for merging what the read and the stream deliver. Headless, so
// the retry rules are unit tested (screens-loader.test.ts); components/app/live/use-screens.ts is the React side.
import { HermesApiError } from "@hermes/client";
import { EMPTY_SCREENS_VIEW, mergeScreensView, type ScreensView } from "@hermes/protocol";

/** "retrying": the read failed for a reason that passes (Vixi waking, a network blip); "unsupported": an instance without the routes. */
export type ScreensStatus = "loading" | "ready" | "retrying" | "unsupported";

/** Only "no such route" means this instance cannot show screens at all. Everything else is worth another try. */
export const screensUnsupported = (e: unknown): boolean => e instanceof HermesApiError && (e.status === 404 || e.status === 405);

/** 1 s, 2 s, 4 s … up to 15 s between tries. */
export const screensRetryDelay = (failures: number): number => Math.min(15_000, 1_000 * 2 ** Math.min(Math.max(0, failures - 1), 4));

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((r) => {
  if (signal.aborted) return r();
  const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); r(); };
  const t = setTimeout(done, ms);
  signal.addEventListener("abort", done);
});

/** Reads the view until it answers or the instance says it has no such route; one failed read never turns the feature off. */
export async function loadScreensView(o: {
  read: () => Promise<ScreensView>; signal: AbortSignal;
  onView: (v: ScreensView) => void; onStatus: (s: ScreensStatus) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  let failures = 0;
  o.onStatus("loading");
  while (!o.signal.aborted) {
    try {
      const v = await o.read();
      if (o.signal.aborted) return;
      o.onView(v);
      o.onStatus("ready");
      return;
    } catch (e) {
      if (o.signal.aborted) return;
      if (screensUnsupported(e)) { o.onStatus("unsupported"); return; }
      failures++;
      o.onStatus("retrying");
    }
    await (o.sleep ?? wait)(screensRetryDelay(failures), o.signal);
  }
}

/**
 * One chat's view, merged from two sources that race: the read (`fromRead`) and the stream (`fromStream`). An answer
 * with a lower seq never replaces a newer one, so a read that lands late cannot undo what the stream already showed.
 * seq starts again at 0 when the instance restarts, so the first view of every stream connection is taken as it is.
 */
export class ScreensViewMerger {
  private cur: ScreensView = EMPTY_SCREENS_VIEW;
  private firstOfStream = true;
  get view(): ScreensView { return this.cur; }
  reset(): ScreensView { this.cur = EMPTY_SCREENS_VIEW; this.firstOfStream = true; return this.cur; }
  /** The stream (re)connected: its next view is the instance's current truth, whatever its seq. */
  streamConnected(): void { this.firstOfStream = true; }
  fromStream(v: ScreensView): ScreensView {
    this.cur = this.firstOfStream ? v : mergeScreensView(this.cur, v);
    this.firstOfStream = false;
    return this.cur;
  }
  fromRead(v: ScreensView): ScreensView {
    this.cur = mergeScreensView(this.cur, v);
    return this.cur;
  }
}
