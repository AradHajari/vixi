"use client";
// Steering a browser screen from the preview: take over, then click / scroll / type in the picture (or use the bar's
// address and text fields, which also bring up the keyboard on phones), and hand it back. Everything is forwarded as the
// same browser tools Vixi uses (instance: screen_view.browser_input); positions are fractions of the picture, so the
// mapping to CSS px lives next to the page's real size. Only after a takeover: until then Vixi drives and the picture is view-only.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { ScreenInput } from "@hermes/protocol";
import { keyInput, steerFraction, wheelScroll } from "../../../lib/devices-ui";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { Glyph } from "../workspace/glyphs";

/** What the Live pane needs from the client to steer (provided by the chat page; absent = view only). */
export interface LiveSteer {
  takeover(deviceId: string, on: boolean): Promise<unknown>;
  input(deviceId: string, input: ScreenInput): Promise<unknown>;
}
export const LiveSteerCtx = createContext<LiveSteer | null>(null);

const WHEEL_MS = 90;
const TEXT_MS = 140;
/** A finger is a click when it lifts within this distance and time of touching down. */
const TAP_SLOP_PX = 10;
const TAP_MS = 600;

/** Pointer, wheel and key handlers for the picture of a taken-over browser. `surface` is the frame box, `enabled` = taken over. */
export function useSteerSurface(deviceId: string, steer: LiveSteer | null, enabled: boolean, surface: RefObject<HTMLDivElement | null>) {
  const [failed, setFailed] = useState(false);
  const send = useCallback((i: ScreenInput) => {
    if (!steer) return;
    steer.input(deviceId, i).then(() => setFailed(false), () => setFailed(true));
  }, [steer, deviceId]);
  const sendRef = useRef(send);
  sendRef.current = send;
  const text = useRef(""), textTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wheel = useRef({ dx: 0, dy: 0 }), wheelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flushText = useCallback(() => {
    clearTimeout(textTimer.current);
    if (text.current) { const t = text.current; text.current = ""; sendRef.current({ type: "text", text: t.slice(0, 2000) }); }
  }, []);

  // The wheel needs a non-passive listener (the page behind must not scroll while the user scrolls the browser).
  useEffect(() => {
    const el = surface.current;
    if (!el || !enabled) return;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const s = wheelScroll(e);
      wheel.current.dx += s.dx; wheel.current.dy += s.dy;
      if (wheelTimer.current) return;
      wheelTimer.current = setTimeout(() => {
        wheelTimer.current = undefined;
        const { dx, dy } = wheel.current;
        wheel.current = { dx: 0, dy: 0 };
        if (dx || dy) sendRef.current({ type: "scroll", ...(dx ? { dx: Math.max(-5000, Math.min(5000, dx)) } : {}), ...(dy ? { dy: Math.max(-5000, Math.min(5000, dy)) } : {}) });
      }, WHEEL_MS);
    };
    el.addEventListener("wheel", on, { passive: false });
    return () => { el.removeEventListener("wheel", on); clearTimeout(wheelTimer.current); wheelTimer.current = undefined; };
  }, [enabled, surface]);
  useEffect(() => () => clearTimeout(textTimer.current), []);

  // A mouse or pen clicks on press. A finger only clicks on a short, still tap: a swipe over the picture must scroll the
  // pane (or the phone's pages), not click through it.
  const touch = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const clickAt = useCallback((el: HTMLElement, clientX: number, clientY: number, button: number) => {
    const img = el.querySelector("img");
    if (!img) return;
    const f = steerFraction(img.getBoundingClientRect(), clientX, clientY);
    if (!f) return;
    flushText();
    el.focus({ preventScroll: true });
    sendRef.current({ type: "click", ...f, ...(button === 2 ? { button: "right" as const } : {}) });
  }, [flushText]);
  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || e.button > 2) return;
    if (e.pointerType === "touch") { touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() }; return; }
    clickAt(e.currentTarget, e.clientX, e.clientY, e.button);
  }, [enabled, clickAt]);
  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const s = touch.current;
    touch.current = null;
    if (!enabled || !s || s.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP_PX || Date.now() - s.t > TAP_MS) return;
    clickAt(e.currentTarget, e.clientX, e.clientY, 0);
  }, [enabled, clickAt]);
  const onPointerCancel = useCallback(() => { touch.current = null; }, []);

  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!enabled || e.nativeEvent.isComposing) return;
    const i = keyInput(e);
    if (!i) return;
    e.preventDefault();
    if (i.type === "text") {
      text.current += i.text;
      clearTimeout(textTimer.current);
      textTimer.current = setTimeout(flushText, TEXT_MS);
    } else { flushText(); sendRef.current(i); }
  }, [enabled, flushText]);

  const onPaste = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const t = e.clipboardData.getData("text/plain");
    if (t) { e.preventDefault(); sendRef.current({ type: "text", text: t.slice(0, 2000) }); }
  }, [enabled]);

  return { onPointerDown, onPointerUp, onPointerCancel, onKeyDown, onPaste, send, failed };
}

/** The bar under a steerable picture: "Take over", or (taken over) back / forward / reload, an address field, a text field and "Hand back". */
export function SteerBar({ deviceId, url, takenOver, steer, send, failed, idle = false }: {
  deviceId: string; url: string | null; takenOver: boolean; steer: LiveSteer; send: (i: ScreenInput) => void; failed: boolean;
  /** Vixi is not using this browser right now: it left the page open for the person. */
  idle?: boolean;
}) {
  const t = useT("app.live");
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState(url ?? "");
  const [typed, setTyped] = useState("");
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setAddress(url ?? ""); }, [url]);
  const toggle = (on: boolean) => { setBusy(true); steer.takeover(deviceId, on).catch(() => undefined).finally(() => setBusy(false)); };

  if (!takenOver) {
    return (
      <div className="lv-steer" data-testid="steer-bar">
        <span className="lv-steer-hint">{idle ? t("steer.leftOpen") : t("steer.hint")}</span>
        <div className="lv-steer-acts">
          <button type="button" className={cx("btn btn-sm shrink-0", idle ? "btn-primary" : "btn-secondary")} onClick={() => send({ type: "activate" })} data-testid="steer-open">
            {t("steer.openPage")}
          </button>
          <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => toggle(true)} data-testid="steer-takeover">
            {t("steer.takeOver")}
          </button>
        </div>
      </div>
    );
  }
  const nav = (action: "back" | "forward" | "reload", label: string, glyph: "back" | "forward" | "reload") => (
    <button type="button" className={cx("icon-btn icon-btn-sm", glyph !== "reload" && "lv-nav-arrow")} aria-label={label} title={label} onClick={() => send({ type: "navigate", action })}><Glyph name={glyph} size={15} /></button>
  );
  return (
    <div className="lv-steer is-on" data-testid="steer-bar" data-on="">
      <div className="lv-steer-row">
        <span className="lv-steer-you" role="status">{t("steer.you")}</span>
        <button type="button" className="btn btn-primary btn-sm shrink-0" disabled={busy} onClick={() => toggle(false)} data-testid="steer-handback">
          {t("steer.handBack")}
        </button>
      </div>
      <div className="lv-steer-row">
        {nav("back", t("steer.back"), "back")}
        {nav("forward", t("steer.forward"), "forward")}
        {nav("reload", t("steer.reload"), "reload")}
        <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); const u = address.trim(); if (u) send({ type: "navigate", url: /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}` }); editing.current = false; }}>
          <input className="input input-sm w-full" dir="auto" inputMode="url" enterKeyHint="go" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={address}
            aria-label={t("steer.address")} placeholder={t("steer.address")}
            onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }} onChange={(e) => setAddress(e.target.value)} />
        </form>
      </div>
      <form className="lv-steer-row" onSubmit={(e) => { e.preventDefault(); if (typed) { send({ type: "text", text: typed }); setTyped(""); } }}>
        <input className="input input-sm min-w-0 flex-1" dir="auto" enterKeyHint="send" value={typed} autoCapitalize="none" aria-label={t("steer.type")} placeholder={t("steer.type")}
          onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className="btn btn-secondary btn-sm shrink-0" disabled={!typed}>{t("steer.send")}</button>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => send({ type: "key", key: "Enter" })}>{t("steer.enter")}</button>
      </form>
      {failed && <p className={cx("lv-steer-hint", "is-err")} role="alert">{t("steer.failed")}</p>}
    </div>
  );
}

/** "Show app" label: names the app when the server knows which one Vixi last used on that computer. */
export function showAppLabel(t: ReturnType<typeof useT>, app: string | null | undefined): string {
  const a = app?.trim();
  return a ? t("steer.showAppNamed", { app: a }) : t("steer.showApp");
}

/**
 * Take over / hand back, and the "show it" action, for one screen: the same two buttons in the bar under an open tile and in a
 * compact row. `kind` decides the show action: a browser tab opens its page, a computer brings the app Vixi last used to the front.
 */
export function TileActions({ deviceId, kind, takenOver, app, steer, idle = false, className }: {
  deviceId: string; kind: "browser" | "computer"; takenOver: boolean; app?: string | null; steer: LiveSteer; idle?: boolean; className?: string;
}) {
  const t = useT("app.live");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = (on: boolean) => { setBusy(true); steer.takeover(deviceId, on).then(() => setFailed(false), () => setFailed(true)).finally(() => setBusy(false)); };
  const show = () => { steer.input(deviceId, { type: "activate" }).then(() => setFailed(false), () => setFailed(true)); };
  return (
    <>
      <div className={cx("lv-steer-acts", className)}>
        <button type="button" className={cx("btn btn-sm shrink-0", idle ? "btn-primary" : "btn-secondary")} onClick={show} data-testid="steer-open">
          {kind === "computer" ? showAppLabel(t, app) : t("steer.openPage")}
        </button>
        {takenOver
          ? <button type="button" className="btn btn-primary btn-sm shrink-0" disabled={busy} onClick={() => toggle(false)} data-testid="steer-handback">{t("steer.handBack")}</button>
          : <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => toggle(true)} data-testid="steer-takeover">{t("steer.takeOver")}</button>}
      </div>
      {failed && <p className="lv-steer-hint is-err" role="alert">{t("steer.failed")}</p>}
    </>
  );
}

/**
 * The bar under a computer's picture. Taking over only pauses Vixi (it waits while you use that computer yourself); there is no
 * remote mouse or keyboard from the preview, so no click, type or address controls. "Show app" brings the app Vixi last used to the front.
 */
export function ComputerBar({ deviceId, takenOver, app, steer }: { deviceId: string; takenOver: boolean; app: string | null | undefined; steer: LiveSteer }) {
  const t = useT("app.live");
  return (
    <div className={cx("lv-steer lv-steer-computer", takenOver && "is-on")} data-testid="steer-bar" data-kind="computer" data-on={takenOver ? "" : undefined}>
      {takenOver ? <span className="lv-steer-you" role="status">{t("steer.you")}</span> : <span className="lv-steer-hint">{t("steer.computerHint")}</span>}
      <TileActions deviceId={deviceId} kind="computer" takenOver={takenOver} app={app} steer={steer} />
    </div>
  );
}
