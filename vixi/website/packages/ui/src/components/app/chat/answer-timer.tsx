"use client";
// The answer timer on the cards that wait for you (@hermes/client answer-timer.ts; server: python answer_timer.py).
// The instance owns the deadline (it goes on while nobody is looking); this shows each card's countdown and holds the
// clock while you are reading: the card is on screen, the page is visible and you moved, scrolled, tapped or typed in the
// last few seconds (or focus is inside the card). Floors never run out: their card says "Waits for you". "On screen" is
// checked per rendered card on every tick (answer-timer-seen.ts): painted on top, in view, not in the hidden main thread
// behind a helper's chat, so a helper's ask no screen shows never counts down.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  countdownSeconds, floorReason, helperRemaining, shownRemaining, type AnswerTimerCard, type AnswerTimerState, type HermesClient,
} from "@hermes/client";
import { CardSlots, cardShown, holdsFor, pageEnv } from "./answer-timer-seen";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { Icon } from "../icons";

const TICK_MS = 500;
const HOLD_EVERY_MS = 2000;   // while reading (the server holds each ping for holdMs, 5 s)
const READ_EVERY_MS = 3000;   // otherwise, just keep the countdowns in step with the server

interface TimerApi {
  register: (id: string, el: HTMLElement | null, helper?: boolean) => () => void;
  view: (id: string) => TimerView | null;
  /** The chat's timer state has been read once (before that, "no view" means "not known yet"). */
  ready: boolean;
}
export interface TimerView {
  seconds: number; total: number; paused: boolean; floor: AnswerTimerCard["floor"]; choice?: string | null; kind: AnswerTimerCard["kind"];
  /** No clock runs (a helper's approval no screen shows): it waits for the person. */
  waits?: boolean;
}

const Ctx = createContext<TimerApi | null>(null);

export function AnswerTimerProvider({ client, sessionId, children }: { client: HermesClient; sessionId: string | null; children: ReactNode }) {
  const slots = useRef(new CardSlots<HTMLElement>());
  const [state, setState] = useState<{ s: AnswerTimerState; at: number } | null>(null);
  const [, setTick] = useState(0);
  const [count, setCount] = useState(0);
  const lastActivity = useRef(0);
  const heldUntil = useRef(0);
  const io = useRef<IntersectionObserver | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => { setState(null); }, [sessionId]);

  // Activity anywhere in the page (the composer included): pointer, scroll, tap, keys.
  useEffect(() => {
    if (!count) return;
    const mark = () => { lastActivity.current = Date.now(); };
    const evs = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of evs) window.addEventListener(e, mark, { passive: true, capture: true });
    window.addEventListener("scroll", mark, { passive: true, capture: true });
    return () => {
      for (const e of evs) window.removeEventListener(e, mark, { capture: true });
      window.removeEventListener("scroll", mark, { capture: true });
    };
  }, [count]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    io.current = new IntersectionObserver((entries) => {
      for (const en of entries) for (const s of slots.current.list()) if (s.el === en.target) s.onScreen = en.isIntersecting;
    });
    for (const s of slots.current.list()) if (s.el) io.current.observe(s.el);
    return () => { io.current?.disconnect(); io.current = null; };
  }, []);

  const register = useCallback((id: string, el: HTMLElement | null, helper = false) => {
    // One registration per rendered card (the same ask can be in the main chat and pinned): each copy removes only its own.
    const twin = el ? slots.current.list().find((s) => s.el === el) : undefined;   // already observed: no new first entry
    const slot = slots.current.add(id, el, helper, twin ? twin.onScreen : typeof IntersectionObserver === "undefined");
    if (el) io.current?.observe(el);
    setCount((n) => n + 1);
    return () => {
      slots.current.remove(slot);
      if (el && !slots.current.watches(el)) io.current?.unobserve(el);
      setCount((n) => n - 1);
    };
  }, []);

  // The loop: only while a card waits in this chat. A hidden page sends nothing (the clock runs on the instance).
  useEffect(() => {
    if (!count || !sessionId) return;
    let live = true, lastHold = 0, lastRead = 0, inFlight = false;
    const take = (s: AnswerTimerState) => { if (live) setState({ s, at: Date.now() }); };
    const tick = () => {
      setTick((n) => n + 1);
      if (inFlight || typeof document === "undefined" || document.visibilityState === "hidden") return;
      const now = Date.now();
      // A helper's approval (docs/SWARM.md §14.1) is held whenever a screen shows it, read or not: with no screen showing
      // it nothing is allowed for the person, and every view that renders it (main chat, helper chat, pinned) holds it.
      // Those pings opt in (`mode: "seen"`): the clock counts while a screen shows the card, and never just because the
      // app is in front. Other cards keep the old meaning: a hold pauses their clock while you read. "Shows" = this copy
      // is painted on top and in view right now (cardShown), not just inside the viewport's geometry.
      const env = pageEnv();
      const { seen, reading } = holdsFor(slots.current.list(), {
        visible: !!env?.visible, now, lastActivity: lastActivity.current, activeEl: document.activeElement,
        kindOf: (id) => stateRef.current?.s.cards.find((c) => c.id === id)?.kind, shown: (s) => cardShown(s.el, env),
      });
      if ((seen.length || reading.length) && now - lastHold >= HOLD_EVERY_MS) {
        lastHold = lastRead = now; inFlight = true;
        if (reading.length) heldUntil.current = now + (stateRef.current?.s.holdMs ?? 5000);
        const pings: Promise<AnswerTimerState>[] = [];
        if (seen.length) pings.push(client.holdAnswerTimer(sessionId, seen, { mode: "seen" }));
        if (reading.length) pings.push(client.holdAnswerTimer(sessionId, reading));
        Promise.allSettled(pings).then((rs) => {
          const last = [...rs].reverse().find((r): r is PromiseFulfilledResult<AnswerTimerState> => r.status === "fulfilled");
          if (last) take(last.value);
        }).finally(() => { inFlight = false; });
      } else if (now - lastRead >= READ_EVERY_MS) {
        lastRead = now; inFlight = true;
        client.answerTimer(sessionId).then(take, () => undefined).finally(() => { inFlight = false; });
      }
    };
    tick();
    const h = setInterval(tick, TICK_MS);
    return () => { live = false; clearInterval(h); };
  }, [count, sessionId, client]); // eslint-disable-line react-hooks/exhaustive-deps

  const api = useMemo<TimerApi>(() => ({
    register,
    view: (id) => {
      if (!state) return null;
      const c = state.s.cards.find((x) => x.id === id);
      if (!c || (!state.s.enabled && !c.forced)) return null;
      const now = Date.now();
      if (c.kind === "helper_approval" || slots.current.isHelper(id)) {
        // A helper's approval: its clock counts only while some screen shows it (`counting`, SWARM §14.1); a clock that
        // does not count means it waits for you.
        const ms = helperRemaining(c, state.at, now);
        if (ms === null) return { seconds: 0, total: c.seconds, paused: false, floor: c.floor, kind: c.kind, waits: !c.floor };
        return { seconds: countdownSeconds(ms), total: c.seconds, paused: false, floor: c.floor, kind: c.kind };
      }
      const ms = shownRemaining(c, state.at, state.s.holdMs, now, heldUntil.current);
      return { seconds: countdownSeconds(ms), total: c.seconds, paused: c.paused || now < heldUntil.current, floor: c.floor, choice: c.choice, kind: c.kind };
    },
    ready: state !== null,
  }), [register, state]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

/** A waiting card's countdown: put `ref` on the card. Null while the card is answered, the timer is off or unknown. */
export function useCardTimer(id: string | null | undefined, waiting: boolean, opts: { helper?: boolean } = {}) {
  const api = useContext(Ctx);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const helper = !!opts.helper;
  useEffect(() => (api && id && waiting ? api.register(id, el, helper) : undefined), [api, id, waiting, el, helper]);
  return { ref: setEl, view: api && id && waiting ? api.view(id) : null, ready: !!api?.ready };
}

/**
 * The countdown line on a card: "Allowing in 14 s" / "Picking “Safari” in 14 s" / "Paused while you read", with a ring
 * that empties; a floor card says it waits for you.
 */
export function TimerPill({ view, className }: { view: TimerView | null; className?: string }) {
  const t = useT("app.chat.timer");
  if (!view) return null;
  if (view.waits) return <span className={cx("badge vx-fade", className)} data-testid="timer-waits">{t("waits")}</span>;
  if (view.floor) {
    return (
      <span className={cx("badge badge-warn vx-fade", className)} data-testid="timer-waits" title={t(`floor.${floorReason(view.floor)}`)}>{t("waits")}</span>
    );
  }
  const frac = view.total ? Math.max(0, Math.min(1, view.seconds / view.total)) : 0;
  const what = view.kind === "question"
    ? view.choice ? t("pickIn", { choice: view.choice, seconds: view.seconds }) : t("goOnIn", { seconds: view.seconds })
    : t("allowIn", { seconds: view.seconds });
  return (
    <span className={cx("badge vx-fade min-w-0 shrink tabular-nums", className)} data-testid="timer-pill" data-paused={view.paused || undefined} role="timer" aria-live="off">
      <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 -rotate-90" aria-hidden>
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="2" />
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${(frac * 37.7).toFixed(2)} 37.7`} strokeLinecap="round" style={{ transition: "stroke-dasharray .5s linear" }} />
      </svg>
      <span className="min-w-0 truncate">{view.paused ? t("paused", { seconds: view.seconds }) : what}</span>
    </span>
  );
}

/** "Answer for me after 20 s" for this chat (in the approval-mode menu); a chat without its own choice follows the default
 *  (on, 20 s; the instance's /hermes-cloud/answer-timer). Shown once the chat exists. */
export function AnswerTimerSetting({ client, sessionId }: { client: HermesClient; sessionId: string | null }) {
  const t = useT("app.chat.timer");
  const common = useT("app.common");
  const descId = useId();
  const [more, setMore] = useState(false);
  const [s, setS] = useState<AnswerTimerState | null>(null);
  useEffect(() => {
    let live = true;
    setS(null);
    if (sessionId) client.answerTimer(sessionId).then((v) => { if (live) setS(v); }, () => undefined);
    return () => { live = false; };
  }, [client, sessionId]);
  if (!s || !sessionId) return null;
  const toggle = async () => {
    const next = !s.enabled;
    setS({ ...s, enabled: next });
    try { setS(await client.setAnswerTimer(sessionId, { enabled: next === s.defaultEnabled ? null : next })); }
    catch { setS(s); }
  };
  // One line in the menu: the checkbox and its name. What it does, and what it never does, opens from the "i" (and is
  // the "i"'s tooltip), like the mode's explanation above it.
  return (
    <div className="mt-1" data-testid="answer-timer-setting">
      <div className="flex items-center gap-1">
        <label className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[14px] px-1.5 py-1 text-fs-13 leading-snug hover:bg-[var(--hover)]">
          <input type="checkbox" className="size-4 shrink-0 accent-[var(--accent,currentColor)]" checked={s.enabled} onChange={() => void toggle()} />
          <span className="min-w-0 truncate font-medium text-text">{t("settingTitle", { seconds: s.seconds })}</span>
        </label>
        <button type="button" className="icon-btn icon-btn-sm shrink-0 text-faint-text" aria-expanded={more} aria-controls={descId}
          aria-label={common("more")} title={t("settingDesc")} data-testid="answer-timer-more" onClick={() => setMore((v) => !v)}>
          <Icon name="info" className="" />
        </button>
      </div>
      <div id={descId} className="vx-collapse" data-open={more} inert={!more}>
        <div><p className="px-1.5 pb-1 text-fs-12 leading-[1.45] text-faint-text" data-testid="answer-timer-desc">{t("settingDesc")}</p></div>
      </div>
    </div>
  );
}
