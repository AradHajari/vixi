"use client";
// Live screens for the chat page (devices-live contract §D client, §E3): one ScreensView (devices + their current
// activity) and the latest frame per watched device. Frames go to a small external store that only the tiles subscribe
// to, so a 4 fps screen never re-renders the chat. Frames are only requested for the devices `watch` lists (the tiles on
// screen); with none the stream still carries `view` events (header live dots, auto-open).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EMPTY_SCREENS_VIEW, mergeScreenFrame, type ScreenFrame, type ScreensView } from "@hermes/protocol";
import { ScreensViewMerger, loadScreensView, type ScreensStatus } from "../../../lib/screens-loader";
import { framesWanted } from "../../../lib/devices-ui";
import { useApp } from "../app-root";

/** The frames stream as the tiles see it: "idle" = no stream is open (nothing is being watched). */
export type ScreensStream = "idle" | "connected" | "reconnecting";

export class FrameStore {
  private frames = new Map<string, ScreenFrame>();
  /** When each device's newest frame arrived here (this device's clock: the server's `at` may be skewed). */
  private received = new Map<string, number>();
  private subs = new Map<string, Set<() => void>>();
  private streamSubs = new Set<() => void>();
  private streamState: ScreensStream = "idle";
  put(f: ScreenFrame, now = Date.now()) {
    const prev = this.frames.get(f.deviceId);
    if (mergeScreenFrame(prev, f) === prev) return; // out of order after a reconnect
    this.frames.set(f.deviceId, f);
    this.received.set(f.deviceId, now);
    this.subs.get(f.deviceId)?.forEach((cb) => cb());
  }
  get = (id: string): ScreenFrame | undefined => this.frames.get(id);
  receivedAt = (id: string): number | null => this.received.get(id) ?? null;
  subscribe(id: string, cb: () => void): () => void {
    let s = this.subs.get(id);
    if (!s) this.subs.set(id, (s = new Set()));
    s.add(cb);
    return () => { s!.delete(cb); };
  }
  getStream = (): ScreensStream => this.streamState;
  setStream(s: ScreensStream) {
    if (s === this.streamState) return;
    this.streamState = s;
    this.streamSubs.forEach((cb) => cb());
  }
  subscribeStream = (cb: () => void): (() => void) => {
    this.streamSubs.add(cb);
    return () => { this.streamSubs.delete(cb); };
  };
  clear() { const ids = [...this.frames.keys()]; this.frames.clear(); this.received.clear(); ids.forEach((id) => this.subs.get(id)?.forEach((cb) => cb())); }
}

/** The latest frame of one device (re-renders only that tile). */
export function useFrame(store: FrameStore, deviceId: string): ScreenFrame | undefined {
  return useSyncExternalStore((cb) => store.subscribe(deviceId, cb), () => store.get(deviceId), () => undefined);
}
/** Whether the frames stream is connected right now (the tiles dim and say "Reconnecting" when it is not). */
export function useScreensStream(store: FrameStore): ScreensStream {
  return useSyncExternalStore(store.subscribeStream, store.getStream, () => "idle" as const);
}

const NONE: string[] = [];

export interface ScreensState {
  view: ScreensView;
  store: FrameStore;
  /** False only when the instance has no screens routes at all (an older instance: no device tiles, no error). */
  available: boolean;
  /** "loading" / "retrying": the view is not known yet, so nothing may be said about a device's screen. */
  status: ScreensStatus;
}

/**
 * `runActive`: a run is going in this chat; `pinned`: you focused a device tile. Frames for `watch` are only asked for
 * while one of them holds and the page is visible (framesWanted); otherwise the stream carries views only.
 */
export function useScreens(sessionId: string | null, opts: { enabled: boolean; watch: string[]; runActive?: boolean; pinned?: boolean }): ScreensState {
  const { client, instance, onReconnect } = useApp();
  const running = instance.status === "running";
  const [view, setView] = useState<ScreensView>(EMPTY_SCREENS_VIEW);
  const [status, setStatus] = useState<ScreensStatus>("loading");
  const [store] = useState(() => new FrameStore());
  const [merger] = useState(() => new ScreensViewMerger());
  const [visible, setVisible] = useState(true);
  const [again, setAgain] = useState(0);
  const frames = framesWanted({ runActive: opts.runActive ?? true, pinned: !!opts.pinned, visible });
  const watch = frames ? opts.watch : NONE;
  const watchKey = [...watch].sort().join(",");
  const watchRef = useRef(watch);
  watchRef.current = watch;

  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  // Another chat: nothing of the previous one stays on screen.
  useEffect(() => { setView(merger.reset()); store.clear(); setStatus("loading"); }, [sessionId, store, merger]);

  // One cheap read per chat: tiles and chips show at once. It is tried again until it answers (Vixi waking, a blip), and
  // read again when Vixi starts running or the realtime socket comes back; only "no such route" turns the feature off.
  useEffect(() => onReconnect(() => setAgain((n) => n + 1)), [onReconnect]);
  useEffect(() => {
    // Only a running Vixi is read: a read of an asleep one wakes it (the edge holds it and asks control), so an open
    // page, even a hidden tab, would wake Vixi again moments after every sleep. The gate (app-root) does the waking.
    if (!running) return;
    const ac = new AbortController();
    void loadScreensView({
      read: () => client.screensView(sessionId), signal: ac.signal,
      onView: (v) => setView(merger.fromRead(v)),
      // A later re-read (Vixi woke, the socket came back) never takes a view that is already showing away.
      onStatus: (s) => setStatus((cur) => (cur === "ready" && s !== "ready" ? cur : s)),
    });
    return () => ac.abort();
  }, [client, sessionId, merger, running, again]);

  const open = opts.enabled && visible && status !== "unsupported";
  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    void client.streamScreens({
      session: sessionId, devices: () => watchRef.current, signal: ac.signal,
      onState: (s) => { if (ac.signal.aborted) return; store.setStream(s); if (s === "connected") merger.streamConnected(); },
      // A view over the stream is as good as the read: the feature works, whatever the read is still doing.
      onView: (v) => { setView(merger.fromStream(v)); setStatus((st) => (st === "unsupported" ? st : "ready")); },
      onFrame: (f) => store.put(f),
    });
    return () => { ac.abort(); store.setStream("idle"); };
  }, [client, sessionId, open, watchKey, store, merger]);

  return { view, store, available: status !== "unsupported", status };
}
