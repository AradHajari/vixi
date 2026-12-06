"use client";
// One device screen (devices-live contract §E3): title bar (OS mark, name, LIVE/idle), the frame with the real pointer and
// a labelled "Vixi" agent pointer, and the current activity over the bottom edge. Frames come from the FrameStore, so only
// this tile re-renders when its screen changes.
import { memo, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ScreenDevice, ScreenFrame } from "@hermes/protocol";
import { cursorAction, cursorNextChange, cursorView, frameFreshness, isBrowserScreen, pointPct, tileState, type CursorView, type TileState } from "../../../lib/devices-ui";
import { relativeTime } from "../../../lib/format";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { OsGlyph } from "./os-glyph";
import { useFrame, useScreensStream, type FrameStore } from "./use-screens";
import { ToolGlyph } from "../chat/tool-icons";
import { Glyph } from "../workspace/glyphs";
import { ComputerBar, LiveSteerCtx, SteerBar, useSteerSurface } from "./browser-steer";

export { cursorAction };

const SILHOUETTE = "M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z";
/** How long a finished activity's title stays over the frame. */
const ACTIVITY_LINGER_MS = 6000;

export type TileSize = "grid" | "focus" | "strip" | "full";

export function StateBadge({ state }: { state: TileState }) {
  const t = useT("app.live");
  if (state === "live") return <span className="lv-badge is-live" data-testid="tile-live">{t("live")}</span>;
  if (state === "offline") return <span className="lv-badge is-off">{t("offline")}</span>;
  if (state === "loading") return null; // nothing is known yet: no claim either way
  return <span className="lv-badge is-idle">{t("idle")}</span>;
}

/** "Browser" / "Computer": the kind of screen a tile or row shows, so two kinds read apart at a glance. */
export function KindChip({ kind }: { kind: "browser" | "computer" }) {
  const t = useT("app.live");
  return <span className="lv-kind" data-kind={kind}>{kind === "browser" ? t("kind.browser") : t("kind.computer")}</span>;
}

/** Re-renders the cursor at each moment its view changes (back to rest, "Still working…", fade) and returns the time to draw. */
function useCursorClock(a: ScreenDevice["activity"] | null | undefined): number {
  const [, tick] = useState(0);
  const now = Date.now();
  const left = cursorNextChange(a, now);
  useEffect(() => {
    if (left == null) return;
    const tm = setTimeout(() => tick((n) => n + 1), left + 5);
    return () => clearTimeout(tm);
  }, [left, a?.callId, a?.state, a?.endedAt]);
  return now;
}

/** The cursor view the tile draws for this frame and step (null: none). Shared by the cursor and the tile's caption logic. */
export function useAgentCursorViews(frame: ScreenFrame | null | undefined, activity: ScreenDevice["activity"] | null, name: string): Array<{ key: string; view: CursorView; label: string }> {
  const t = useT("app.live");
  const now = useCursorClock(activity);
  if (!frame || frame.cursorInFrame) return []; // no picture, or the page's own cursor is already in it
  const base = { frame, now, stillLabel: t("cursor.still"), workingLabel: t("cursor.working") };
  if (frame.agents?.length) {
    const out: Array<{ key: string; view: CursorView; label: string }> = [];
    frame.agents.forEach((a, i) => {
      // with one agent the instance's richer title ("Clicking “Send” in Mail"); with several, each one's own verb under its name
      const title = frame.agents!.length === 1 && cursorAction(activity) && activity ? activity.title : a.verb ?? "";
      const view = cursorView({ ...base, activity, target: a.busy ? { x: a.x, y: a.y } : null, verb: a.verb ?? "", busy: a.busy, index: i, title });
      if (view) out.push({ key: a.label, view, label: frame.agents!.length > 1 ? `${a.label} · ${view.label}` : view.label });
    });
    return out;
  }
  const view = cursorView({ ...base, activity, target: frame.agentCursor });
  return view ? [{ key: name, view, label: view.label }] : [];
}

function AgentCursor({ frame, view, label, callId }: { frame: ScreenFrame; view: CursorView; label: string; callId?: string }) {
  const at = view.at;
  const pos = pointPct(at, frame);
  if (!pos) return null;
  const action = view.action;
  const rest = view.mode === "rest";
  const side = rest || at.x / frame.w > 0.5 ? "left" : "right";   // the words go to the side with more room (the tag is also capped to that room in CSS)
  const vside = at.y / frame.h > 0.86 ? "up" : "down";   // near the bottom edge the words go above the cursor, never clipped
  return (
    <span className="lv-cursor lv-cursor-agent" data-testid="agent-cursor" data-mode={view.mode} data-rest={rest ? "" : undefined} data-side={side} data-vside={vside} data-action={action ?? undefined} data-mouse={view.mouse ?? undefined} aria-hidden
      style={{ ...pos, ["--px" as string]: Math.min(1, Math.max(0, at.x / frame.w)) }}>
      {!rest && (view.mouse === "click" || view.mouse === "dblclick" || view.mouse === "rightclick") && <span key={callId} className="lv-ripple" />}
      <svg width="20" height="25" viewBox="0 0 24 30" fill="none">
        <defs><linearGradient id="lv-agent-g" x1="3" y1="3" x2="19" y2="20" gradientUnits="userSpaceOnUse"><stop stopColor="#00b8aa" /><stop offset=".45" stopColor="#5b4ff5" /><stop offset="1" stopColor="#9d90ff" /></linearGradient></defs>
        <path d={SILHOUETTE} fill="url(#lv-agent-g)" stroke="white" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
      <span className="lv-cursor-tag" title={label}><span className="lv-cursor-text">{label}</span>{action === "type" && <span className="lv-typing" aria-hidden><i /><i /><i /></span>}</span>
    </span>
  );
}

function AgentCursors({ frame, views, callId }: { frame: ScreenFrame; views: Array<{ key: string; view: CursorView; label: string }>; callId?: string }) {
  return <>{views.map((v) => <AgentCursor key={v.key} frame={frame} view={v.view} label={v.label} callId={callId} />)}</>;
}

function UserCursor({ frame }: { frame: ScreenFrame }) {
  const pos = pointPct(frame.cursor, frame);
  if (!pos) return null;
  return (
    <span className="lv-cursor lv-cursor-user" data-testid="user-cursor" aria-hidden style={pos}>
      <svg width="14" height="20" viewBox="0 0 14 20"><path d="M1 1v15.5l3.9-3.7 2.6 6 2.6-1.1-2.5-5.9H13L1 1Z" fill="#fff" stroke="#111" strokeWidth="1.2" strokeLinejoin="round" /></svg>
    </span>
  );
}

/** The activity title while it runs, and a few seconds after. */
function useShownActivity(d: ScreenDevice): ScreenDevice["activity"] {
  const a = d.activity;
  const [, tick] = useState(0);
  const ended = a && a.state !== "running" && a.endedAt ? a.endedAt : null;
  useEffect(() => {
    if (!ended) return;
    const left = ended + ACTIVITY_LINGER_MS - Date.now();
    if (left <= 0) return;
    const tm = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(tm);
  }, [ended]);
  if (!a) return null;
  if (a.state === "running") return a;
  return ended && Date.now() - ended < ACTIVITY_LINGER_MS ? a : null;
}

const KIND_ICON = { computer: "cursor", terminal: "terminal", files: "file", browser: "globe" } as const;

/** "Last seen 12 s ago" for a picture that stopped updating (seconds while it is recent, then the app's relative time). */
function lastSeenText(t: ReturnType<typeof useT>, receivedAt: number, now: number): string {
  const s = Math.max(1, Math.round((now - receivedAt) / 1000));
  return s < 90 ? t("stale.lastSeenSeconds", { n: s }) : t("stale.lastSeen", { when: relativeTime(receivedAt, now) });
}

export const ScreenTile = memo(function ScreenTile({ device, store, size, watched, placeholder, onOpen, actions, className }: {
  device: ScreenDevice; store: FrameStore; size: TileSize;
  /** Frames are being requested for this tile (shows "Connecting…" until the first one). */
  watched: boolean;
  /** Drawn for a connected device the screens view has not listed yet: it only says "Connecting…", never why it cannot show. */
  placeholder?: boolean;
  onOpen?: () => void;
  actions?: ReactNode;
  className?: string;
}) {
  const t = useT("app.live");
  const frame = useFrame(store, device.deviceId);
  const stream = useScreensStream(store);
  // A route error for this device (screen_view_off, unsupported, device_offline, capture_failed), from the screens view.
  const error = device.error ?? null;
  const failed = error === "capture_failed" && !frame;
  // Safari window capture needs Screen Recording for Vixi AI; without it nothing is shown (never the whole display).
  const denied = error === "screen_recording_denied";
  const state: TileState = error === "device_offline" ? "offline" : error === "unsupported" ? "unsupported" : tileState(device, { placeholder });
  const activity = useShownActivity(device);
  const cursorViews = useAgentCursorViews(frame, activity, t("agent"));
  const off = error === "screen_view_off";
  const loading = state === "loading";
  const blocked = !loading && (state === "offline" || state === "unsupported" || off || failed || denied);
  const picture = frame && !blocked && !loading;
  // A picture is only "live" while frames keep arriving: after 3 s without one (the stream dropped, the computer stopped
  // answering, or this tile is not being watched) it dims and says how old it is.
  const receivedAt = picture ? store.receivedAt(device.deviceId) : null;
  const [now, setNow] = useState(() => Date.now());
  // No picture ever arrived (an error page, a tab that cannot be captured): after a few seconds stop saying "Connecting…".
  const [gaveUp, setGaveUp] = useState(false);
  const noPicture = !picture && !blocked;
  useEffect(() => {
    if (!noPicture || !(watched || loading)) { setGaveUp(false); return; }
    const id = setTimeout(() => setGaveUp(true), 6000);
    return () => clearTimeout(id);
  }, [noPicture, watched, loading]);
  useEffect(() => {
    if (!picture) return;
    setNow(Date.now());
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [picture]);
  // The tab is in the background (Safari will not photograph it): the last picture stays and the tile says so instead of "Last seen N s ago".
  const paused = (frame ? frame.paused : device.paused) === "background" && !blocked && !loading;
  // A browser Vixi is not using is not photographed any more (the tile keeps its last view): quiet is not "stale" there.
  const parked = !!picture && device.activity?.state !== "running";
  const freshness = frameFreshness({ receivedAt, now, stream: watched ? stream : "connected" });
  const fresh = parked && freshness === "stale" ? "fresh" : freshness;
  const staleText = fresh === "reconnecting" ? t("stale.reconnecting") : fresh === "stale" && receivedAt && !paused ? lastSeenText(t, receivedAt, now) : null;
  const pausedText = paused ? t("paused.background", { browser: device.browser?.kind === "safari" ? "Safari" : "the browser" }) : null;
  const shownState: TileState = state === "live" && fresh !== "fresh" ? "idle" : state;
  const isBrowser = isBrowserScreen(device);
  const label = isBrowser ? device.name : t("screenOf", { name: device.name });
  // A browser screen can be steered once you take it over (focused / full size, not the small grid or strip tiles).
  const steer = useContext(LiveSteerCtx);
  const takenOver = isBrowser ? device.browser?.takenOver === true : device.computer?.takenOver === true;
  const big = size === "focus" || size === "full";
  // Only a browser's picture can be clicked and typed into. A computer has no remote mouse or keyboard here: taking it over only pauses Vixi.
  const canSteer = isBrowser && !!steer && !!picture && big;
  const computerBar = !isBrowser && !!steer && big && device.online;
  const surface = useRef<HTMLDivElement>(null);
  const handlers = useSteerSurface(device.deviceId, steer, canSteer && takenOver, surface);

  const body = (
    <>
      <div className="lv-tile-bar">
        {isBrowser ? <Glyph name="globe" size={16} className="text-muted" /> : <OsGlyph os={device.os} className="size-4 text-muted" />}
        <span className="lv-tile-name" title={device.name}>{device.name}</span>
        <KindChip kind={isBrowser ? "browser" : "computer"} />
        <StateBadge state={shownState} />
        {actions}
      </div>
      <div ref={surface} className="lv-frame" style={frame ? { aspectRatio: `${frame.w} / ${frame.h}` } : undefined} data-stale={picture && fresh !== "fresh" ? fresh : undefined}
        data-source={isBrowser ? "browser" : undefined} data-steer={canSteer && takenOver ? "" : undefined}
        {...(canSteer && takenOver ? { tabIndex: 0, role: "application", "aria-label": label, onPointerDown: handlers.onPointerDown, onPointerUp: handlers.onPointerUp, onPointerCancel: handlers.onPointerCancel, onKeyDown: handlers.onKeyDown, onPaste: handlers.onPaste } : {})}>
        {picture ? (
          <>
            {/* The picture is the image; the pointers over it are decoration. The caption below is real text (a live region). */}
            {/* eslint-disable-next-line @next/next/no-img-element -- live pixels pushed over SSE */}
            <img src={`data:image/jpeg;base64,${frame.data}`} alt={label} draggable={false} />
            {size !== "strip" && fresh === "fresh" && <UserCursor frame={frame} />}
            {size !== "strip" && fresh === "fresh" && <AgentCursors frame={frame} views={cursorViews} callId={activity?.callId} />}
            {staleText && <span className={cx("lv-stale", size === "strip" && "sr-only")} data-testid="tile-stale" data-reason={fresh}>{staleText}</span>}
            {pausedText && <span className={cx("lv-stale lv-paused", size === "strip" && "sr-only")} data-testid="tile-paused" data-reason="background" role="status">{pausedText}</span>}
          </>
        ) : blocked ? (
          <div className="lv-frame-ph" data-testid="tile-blocked" data-reason={off ? "screen_view_off" : denied ? "screen_recording_denied" : failed ? "capture_failed" : state}>
            <div className={cx(size === "strip" && "hidden")}>
              <strong>{denied ? t("state.recordingTitle") : off ? t("state.offTitle", { name: device.name }) : failed ? t("state.failedTitle", { name: device.name }) : state === "offline" ? t("state.offlineTitle", { name: device.name }) : t("state.unsupportedTitle", { name: device.name })}</strong>
              {size !== "grid" && <span>{denied ? t("state.recordingBody") : off ? t("state.offBody") : failed ? t("state.failedBody") : state === "offline" ? t("state.offlineBody") : t("state.unsupportedBody")}</span>}
            </div>
          </div>
        ) : pausedText ? (
          <div className="lv-frame-ph lv-paused" data-testid="tile-paused" data-reason="background" role="status">
            <span className={cx(size === "strip" && "hidden")}>{pausedText}</span>
          </div>
        ) : (
          <div className="lv-frame-ph" data-testid={loading ? "tile-loading" : "tile-waiting"}>
            {(watched || loading) && !gaveUp && <span className="lv-shimmer" aria-hidden />}
            <span className={cx("relative", size === "strip" && "hidden")}>{gaveUp ? t("steer.leftOpen") : watched || loading ? t("connecting", { name: device.name }) : t("waiting")}</span>
          </div>
        )}
      </div>
    </>
  );
  // What Vixi is doing on this screen. It sits over the frame's bottom edge but outside the tile's button (a button hides
  // its content from assistive tech), as a polite live region: a new step is announced once, never per frame.
  // On a browser screen the agent's cursor already says the step ("Clicking “Sign in”"), so the bar over the bottom edge
  // would repeat it: the words stay for assistive tech only. Without the cursor (hidden, stale picture) the bar shows them.
  const cursorSaysIt = isBrowser && !!picture && fresh === "fresh" && (cursorViews.length > 0 || !!frame.cursorInFrame);
  const showActivity = !!activity && size !== "strip" && !cursorSaysIt;
  const caption = (
    <div className={showActivity ? "lv-activity" : "sr-only"} data-testid={showActivity ? "tile-activity" : undefined} role="status" aria-live="polite" aria-atomic="true">
      {showActivity && <ToolGlyph name={KIND_ICON[activity.kind]} className="size-3.5 shrink-0 opacity-80" strokeWidth={1.9} />}
      <span>{activity && size !== "strip" ? activity.title : ""}</span>
    </div>
  );

  return (
    <section className={cx("lv-tile", className)} data-testid="screen-tile" data-device={device.deviceId} data-state={shownState} data-size={size} data-kind={isBrowser ? "browser" : "computer"} data-clickable={onOpen ? "" : undefined} aria-label={device.name}>
      <div className="lv-tile-main">
        {onOpen ? <button type="button" className="lv-tile-btn" onClick={onOpen} aria-label={t("focus", { name: device.name })}>{body}</button> : body}
        {caption}
      </div>
      {computerBar && steer && <ComputerBar deviceId={device.deviceId} takenOver={takenOver} app={device.computer?.app} steer={steer} />}
      {canSteer && steer && <SteerBar deviceId={device.deviceId} url={device.browser?.url ?? null} takenOver={takenOver} steer={steer} send={handlers.send} failed={handlers.failed} idle={parked} />}
    </section>
  );
});
