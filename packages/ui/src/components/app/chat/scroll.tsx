"use client";
// Stick-to-bottom scrolling for the thread: follows new content smoothly (rAF-eased scrollTop) while you are at the
// bottom, lets go the moment you scroll up (wheel, touch, keys, scrollbar), offers "Jump to latest", and re-sticks when
// you return to the bottom. Content changes above the viewport keep your place (CSS scroll anchoring) once you scrolled
// up; while it sticks to the bottom, anchoring is off (it would pull the view up as rows above change, e.g. a chat that
// opens while its reads land one by one) and a move off the bottom that is not yours goes straight back.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { UiGlyph } from "./tool-icons";
import { useReducedMotion } from "./reveal";

const NEAR = 24; // px from the bottom that counts as "at the bottom"
const SHOW_PILL = 160; // px away before the pill appears
const NEVER = Number.NEGATIVE_INFINITY; // no input yet (not "at page load": `performance.now()` starts near 0)

/**
 * What a scroll event means for sticking to the bottom. `user`: the person's own input just before it; `follows`: new
 * content may be followed now (not right after they opened a card). Pure.
 */
export function scrollStep(s: { stuck: boolean; user: boolean; follows: boolean; top: number; lastTop: number; gap: number }): { stuck: boolean; back: boolean } {
  // They scrolled up: let go.
  if (s.user && s.top < s.lastTop - 1) return { stuck: false, back: false };
  // Back at the bottom (theirs, or while let go): stick again.
  if (s.gap <= NEAR && (s.user || !s.stuck) && s.top >= s.lastTop) return { stuck: true, back: false };
  // Stuck, and something else moved the view off the bottom (scroll anchoring, a clamp, a focus): straight back.
  return { stuck: s.stuck, back: s.stuck && !s.user && s.follows && s.gap > NEAR };
}

/** `live`: content is streaming in. Growth follows while live and whenever it is not the user's own doing (opening a card keeps your place). */
export function useStickToBottom(live: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const raf = useRef(0);
  const lastTop = useRef(0);
  const intentAt = useRef(NEVER); // last user scroll input (wheel/touch/keys/scrollbar)
  const dragging = useRef(false);
  const [away, setAway] = useState(false);
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  // Keep following briefly after the run ends, while the text reveal catches up and the footer settles.
  const followUntil = useRef(0);
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => { if (!live) followUntil.current = performance.now() + 900; }, [live]);
  // A press or key inside the thread (opening a card, a menu) is the user's own growth: when idle it keeps its place.
  // Anything else that grows the thread while you sit at the bottom (a card that arrives after the run, the composer
  // gaining a row) still follows, so nothing new lands out of sight.
  const touchedAt = useRef(NEVER);
  const following = () => liveRef.current || performance.now() < followUntil.current || performance.now() - touchedAt.current > 700;

  const stop = () => { cancelAnimationFrame(raf.current); raf.current = 0; };
  /** Stuck to the bottom: no scroll anchoring (it keeps a row above in place, not the bottom); let go: it keeps your place. */
  const stick = (v: boolean) => {
    stuck.current = v;
    const el = scrollRef.current;
    if (el) el.style.overflowAnchor = v ? "none" : "";
  };

  /** Ease scrollTop toward the bottom until it gets there (or the user takes over). */
  const follow = useCallback((instant = false) => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    // Far away (history just loaded, a chat switch) or reduced motion: jump.
    if (instant || reducedRef.current || gap > el.clientHeight * 2.5) {
      stop();
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      return;
    }
    if (raf.current) return;
    let last = performance.now();
    const tick = (now: number) => {
      const s = scrollRef.current;
      if (!s || !stuck.current) { raf.current = 0; return; }
      const goal = s.scrollHeight - s.clientHeight;
      const d = goal - s.scrollTop;
      if (d <= 0.5) { raf.current = 0; return; }
      const k = 1 - Math.pow(0.8, Math.min(64, now - last) / 16.7); // ≈20% of the gap per 60 fps frame
      last = now;
      s.scrollTop += Math.max(1, d * k);
      lastTop.current = s.scrollTop;
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, []);

  const scrollToBottom = useCallback((opts: { instant?: boolean; smooth?: boolean } = {}) => {
    stick(true);
    setAway(false);
    followUntil.current = performance.now() + 900;
    const el = scrollRef.current;
    if (!el) return;
    // Far away (a long thread): jump. A smooth scroll aims at the height it had when it started and stops short of the
    // bottom when the thread grows under it (QA-037: Jump to latest left 900 px).
    if (opts.smooth && !reducedRef.current && el.scrollHeight - el.clientHeight - el.scrollTop <= el.clientHeight * 2.5) { stop(); el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); return; }
    follow(opts.instant);
  }, [follow]);

  // Follow growth of the content (streaming text, tool cards, images) and of the viewport (composer grows, rotate).
  useLayoutEffect(() => {
    const el = scrollRef.current, content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stuck.current) { if (following()) follow(); }
      else setAway(el.scrollHeight - el.clientHeight - el.scrollTop > SHOW_PILL);
    });
    ro.observe(content);
    ro.observe(el);
    return () => ro.disconnect();
  }, [follow]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.style.overflowAnchor = stuck.current ? "none" : "";
    const mark = () => { intentAt.current = performance.now(); };
    const onWheel = (e: WheelEvent) => {
      mark();
      if (e.deltaY < 0 && stuck.current) { stick(false); stop(); }
    };
    const touch = () => { touchedAt.current = performance.now(); };
    el.addEventListener("pointerdown", touch, true);
    el.addEventListener("keydown", touch, true);
    const onKey = (e: KeyboardEvent) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) mark(); };
    const onDown = (e: PointerEvent) => {
      // A press on the scrollbar itself (the scroller is the target, outside its content box).
      if (e.target === el && e.offsetX > el.clientWidth) { dragging.current = true; mark(); }
    };
    const onUp = () => { dragging.current = false; };
    const onScroll = () => {
      const top = el.scrollTop;
      const gap = el.scrollHeight - el.clientHeight - top;
      const user = dragging.current || performance.now() - intentAt.current < 400;
      const next = scrollStep({ stuck: stuck.current, user, follows: following(), top, lastTop: lastTop.current, gap });
      if (next.stuck !== stuck.current) { stick(next.stuck); if (!next.stuck) stop(); }
      lastTop.current = top;
      if (next.back) { follow(true); return; }
      setAway(!stuck.current && gap > SHOW_PILL);
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", mark, { passive: true });
    el.addEventListener("touchmove", mark, { passive: true });
    el.addEventListener("keydown", onKey);
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("pointerdown", touch, true);
      el.removeEventListener("keydown", touch, true);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", mark);
      el.removeEventListener("touchmove", mark);
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      el.removeEventListener("scroll", onScroll);
    };
  }, [follow]); // (`following` and `stick` read refs only)

  useEffect(() => () => stop(), []);

  return { scrollRef, contentRef, away, scrollToBottom, isStuck: () => stuck.current };
}

/** "Jump to latest ↓": fades in while you are away from the bottom. */
export function JumpPill({ show, onClick, live }: { show: boolean; onClick: () => void; live?: boolean }) {
  const t = useT("app.chat.scroll");
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-7 z-10 flex justify-center">
      <button type="button" onClick={onClick} data-show={show} tabIndex={show ? 0 : -1} aria-hidden={!show} aria-label={t("jump")} title={t("jump")} className="ct-jump" data-testid="jump-latest">
        <UiGlyph name="arrow" className="size-[18px]" strokeWidth={1.8} />
        {live && <span className="ct-jump-dot" aria-hidden />}
      </button>
    </div>
  );
}
