// Live screens of the user's paired computers (docs/SCREEN-VIEW.md). Mirrors the live browser (browser-stream.ts): one SSE
// stream per watcher, `view` on change, `frame` for the devices asked for. Reconnects through the shared resilient stream
// (resilient-stream.ts: 35 s liveness watchdog, jittered backoff, kicks on `online` / visible). `devices` may be a function:
// it is read on every (re)connect so frames are only requested for the tiles on screen.
import { parseScreenFrame, parseScreensView, type ScreenFrame, type ScreenInput, type ScreensView } from "@hermes/protocol";
import { resilientSse, type KickSource } from "./resilient-stream";
import { readSse, type SseEvent } from "./sse";

export const SCREENS_PATH = "/u/hermes-cloud/screens";
export const SCREENS_RECONNECT_MIN_MS = 500;
export const SCREENS_RECONNECT_MAX_MS = 8000;

export interface ScreensTransport {
  /** GET a JSON edge path (authenticated). */
  get(path: string): Promise<unknown>;
  /** GET an SSE edge path (authenticated); resolves with the open response. */
  stream(path: string, signal: AbortSignal): Promise<Response>;
  /** POST a JSON body to an edge path (authenticated); resolves with the parsed answer. */
  post?(path: string, body: unknown): Promise<unknown>;
  /** The edge base URL. */
  edgeUrl(): string;
}

export interface StreamScreensOptions {
  /** The chat: its devices come first in every `view`. */
  session?: string | null;
  /** Devices to receive frames for (≤ 8). Empty = views only. A function is re-read on every reconnect. */
  devices?: string[] | (() => string[]);
  onView: (v: ScreensView) => void;
  onFrame?: (f: ScreenFrame) => void;
  /** "connected" once a connection answers, "reconnecting" when it dropped or went silent (the tiles dim on it). */
  onState?: (s: "connected" | "reconnecting") => void;
  signal: AbortSignal;
  /** null = no reconnect kicks (default: browser `online` / visible). React Native passes its own source. */
  kicks?: KickSource | null;
  /** Tests. */
  sleep?: (ms: number) => Promise<void>;
  silenceMs?: number;
  random?: () => number;
}

function query(session: string | null | undefined, devices: string[]): string {
  const q: string[] = [];
  if (session) q.push(`session=${encodeURIComponent(session)}`);
  if (devices.length) q.push(`devices=${devices.slice(0, 8).map(encodeURIComponent).join(",")}`);
  return q.length ? `?${q.join("&")}` : "";
}

export class ScreensApi {
  constructor(private t: ScreensTransport) {}

  /** `GET /screens/view`: every paired computer (the chat's first when `sessionId` is given). */
  async view(sessionId?: string | null): Promise<ScreensView> {
    return parseScreensView(await this.t.get(`${SCREENS_PATH}/view${query(sessionId, [])}`));
  }

  /**
   * Steer a browser screen from the preview. `takeover(id, true)` first (Vixi's browser tools then wait and the user's input is
   * accepted), `input(id, …)` for each click / scroll / key / text / navigation (positions are fractions of the picture),
   * `takeover(id, false)` hands the browser back to Vixi.
   */
  async takeover(deviceId: string, on: boolean): Promise<{ ok: boolean; takenOver: boolean }> {
    return (await this.post(`${SCREENS_PATH}/${encodeURIComponent(deviceId)}/takeover`, { on })) as { ok: boolean; takenOver: boolean };
  }
  async input(deviceId: string, input: ScreenInput): Promise<{ ok: boolean }> {
    return (await this.post(`${SCREENS_PATH}/${encodeURIComponent(deviceId)}/input`, input)) as { ok: boolean };
  }
  private post(path: string, body: unknown): Promise<unknown> {
    if (!this.t.post) return Promise.reject(new Error("steering is not available here"));
    return this.t.post(path, body);
  }

  private dispatch(e: SseEvent, onView?: (v: ScreensView) => void, onFrame?: (f: ScreenFrame) => void) {
    try {
      const data: unknown = JSON.parse(e.data);
      if (e.event === "view") onView?.(parseScreensView(data));
      else if (e.event === "frame") onFrame?.(parseScreenFrame(data));
    } catch { /* off-contract event */ }
  }

  /** One stream until it ends or fails (no reconnect). Malformed events are dropped, never half-applied. */
  async streamOnce(o: { session?: string | null; devices?: string[]; signal: AbortSignal; onView?: (v: ScreensView) => void; onFrame?: (f: ScreenFrame) => void }): Promise<void> {
    const res = await this.t.stream(`${SCREENS_PATH}/stream${query(o.session, o.devices ?? [])}`, o.signal);
    await readSse(res, (e) => this.dispatch(e, o.onView, o.onFrame), o.signal);
  }

  /** Keeps the stream open until `signal` aborts: reconnects after a drop or 35 s of silence (fast again after a healthy stream). */
  async stream(o: StreamScreensOptions): Promise<void> {
    const sleep = o.sleep;
    await resilientSse({
      signal: o.signal, minMs: SCREENS_RECONNECT_MIN_MS, maxMs: SCREENS_RECONNECT_MAX_MS, trackIds: false,
      ...(o.kicks !== undefined ? { kicks: o.kicks } : {}), ...(o.silenceMs ? { silenceMs: o.silenceMs } : {}), ...(o.random ? { random: o.random } : {}),
      ...(sleep ? { sleep: (ms: number) => sleep(ms) } : {}),
      onState: (s) => { if (s !== "connecting") o.onState?.(s); },
      open: (c) => this.t.stream(`${SCREENS_PATH}/stream${query(o.session, typeof o.devices === "function" ? o.devices() : (o.devices ?? []))}`, c.signal),
      onEvent: (e) => this.dispatch(e, o.onView, o.onFrame),
    });
  }
}
