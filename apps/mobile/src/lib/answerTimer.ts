// The answer timer on a phone approval card (iOS QA r2; web: packages/ui answer-timer.tsx, server: answer_timer.py).
// The instance owns the deadline. While the card waits and the app is in front (the chat scrolls the card into view), the
// phone holds the clock, so it never allows anything behind the person's back while they are looking at the chat; the
// countdown is always shown, and the card offers to switch the timer off for this chat. A closed or backgrounded app
// sends nothing: then the clock runs on the instance and the card later reads "Allowed automatically after N s".
import { countdownSeconds, shownRemaining, type AnswerTimerCard, type AnswerTimerState } from "@hermes/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { hermes } from "./hermes";

const TICK_MS = 1000;
const HOLD_EVERY_MS = 2000; // the server keeps each hold for holdMs (5 s)

export interface CardTimerView { seconds: number; total: number; paused: boolean; floor: AnswerTimerCard["floor"] }

/** The view of one card from a server read taken at `at` (null = no timer runs on it). Pure, for the test. */
export function cardTimerView(s: AnswerTimerState, at: number, id: string, now: number, heldUntil: number): CardTimerView | null {
  const c = s.cards.find((x) => x.id === id);
  if (!c || (!s.enabled && !c.forced)) return null;
  const ms = shownRemaining(c, at, s.holdMs, now, heldUntil);
  return { seconds: countdownSeconds(ms), total: c.seconds, paused: c.paused || now < heldUntil, floor: c.floor };
}

/** The words on the card: always says what the timer will do, so nothing is allowed silently. */
export function timerLabel(v: CardTimerView): string {
  if (v.floor) return "Waits for you";
  return v.paused ? `Paused while you're here · allows once in ${v.seconds} s if you leave` : `Allows once in ${v.seconds} s`;
}

export function useApprovalTimer(sessionId: string | null | undefined, id: string, waiting: boolean) {
  const [state, setState] = useState<{ s: AnswerTimerState; at: number } | null>(null);
  const [, setTick] = useState(0);
  const heldUntil = useRef(0);
  const live = !!sessionId && waiting;
  useEffect(() => {
    if (!live || !sessionId) return;
    let alive = true, inFlight = false, lastHold = 0;
    const take = (s: AnswerTimerState) => { if (alive) setState({ s, at: Date.now() }); };
    const tick = () => {
      setTick((n) => n + 1);
      if (inFlight || AppState.currentState !== "active") return;
      const now = Date.now();
      if (now - lastHold < HOLD_EVERY_MS) return;
      lastHold = now; inFlight = true;
      heldUntil.current = now + 5000;
      hermes.holdAnswerTimer(sessionId, [id]).then(take, () => undefined).finally(() => { inFlight = false; });
    };
    tick();
    const h = setInterval(tick, TICK_MS);
    return () => { alive = false; clearInterval(h); };
  }, [live, sessionId, id]);
  const turnOff = useCallback(async () => {
    if (!sessionId) return;
    try { const s = await hermes.setAnswerTimer(sessionId, { enabled: false }); setState({ s, at: Date.now() }); } catch { /* keep the countdown */ }
  }, [sessionId]);
  const view = live && state ? cardTimerView(state.s, state.at, id, Date.now(), heldUntil.current) : null;
  return { view, turnOff };
}
