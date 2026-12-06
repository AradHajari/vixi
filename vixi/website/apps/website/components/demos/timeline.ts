/**
 * A tiny timeline engine for the scripted demos.
 *
 * Every demo is a pure function of `t` (ms since the start of the film). The clock advances on a timer, once per
 * coarse step (default 40 ms of script time), only while the demo is in view, the tab is visible and nobody paused
 * it, so React re-renders under 25 times a second and nothing runs between steps; CSS transitions
 * smooth everything in between. Server render and first client render both use t = 0 (or the final
 * frame when autoplay is off), so hydration is deterministic.
 */

/* ---------- pure helpers used by the scripts ---------- */

/** 0..1 progress of t between a and b. */
export function prog(t: number, a: number, b: number): number {
  if (b <= a) return t >= b ? 1 : 0;
  return Math.min(1, Math.max(0, (t - a) / (b - a)));
}
/** Eased (cubic out) progress. */
export function ease(t: number, a: number, b: number): number {
  const p = prog(t, a, b);
  return 1 - Math.pow(1 - p, 3);
}
/** Text typed at `cps` characters per second starting at `at`. */
export function typed(text: string, t: number, at: number, cps = 42): string {
  if (t < at) return "";
  const n = Math.floor(((t - at) / 1000) * cps);
  return n >= text.length ? text : text.slice(0, n);
}
/** When typing of `text` (started at `at`) finishes. */
export function typedEnd(text: string, at: number, cps = 42): number {
  return at + Math.ceil((text.length / cps) * 1000);
}
/** Streamed words (LLM-style) at `wps` words per second. */
export function streamed(text: string, t: number, at: number, wps = 16): string {
  if (t < at) return "";
  const words = text.split(/(\s+)/);
  const n = Math.floor(((t - at) / 1000) * wps) * 2;
  return n >= words.length ? text : words.slice(0, n).join("");
}
export function streamedEnd(text: string, at: number, wps = 16): number {
  return at + Math.ceil((text.split(/\s+/).length / wps) * 1000);
}
/** Integer count-up between a and b. */
export function countUp(t: number, a: number, b: number, to: number, from = 0): number {
  return Math.round(from + (to - from) * ease(t, a, b));
}

/* ---------- the clock (framework-free) ---------- */

/**
 * Global slowdown of every scripted film: one script millisecond takes PACE wall milliseconds. Scripts, `t`, seek
 * positions and durations all stay in script time; only the clock's speed changes. 1.4 gives every message at
 * least ~1 s on screen (most 2+ s), and the 3.2 s final hold becomes ~4.5 s.
 */
export const PACE = 1.4;

/** While the mouse is over a video it plays at 0.75 speed (smooth, not paused). */
export const HOVER_SPEED = 0.75;
/** Calls `set(HOVER_SPEED)` while a mouse pointer is over `el` and `set(1)` otherwise (touch and pen never slow it). Returns the cleanup. */
export function bindHoverSpeed(el: Element | null, set: (speed: number) => void): () => void {
  if (!el) return () => {};
  const on = (e: Event) => { if ((e as PointerEvent).pointerType === "mouse") set(HOVER_SPEED); };
  const off = () => set(1);
  el.addEventListener("pointerenter", on);
  el.addEventListener("pointerleave", off);
  return () => { el.removeEventListener("pointerenter", on); el.removeEventListener("pointerleave", off); set(1); };
}

/**
 * A timer clock with play/pause/seek. Time only advances while running, at 1/PACE script time per wall time.
 * It wakes once per publish step (`step` ms of script time, default 40), not every animation frame: the films are
 * pure functions of t published in 40 ms steps anyway, so a per-frame loop only burned main-thread time (home TBT).
 */
export class Clock {
  t = 0;
  /** Playback rate on top of PACE (1 = normal; HOVER_SPEED while the mouse is over the video). */
  speed = 1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  constructor(private opts: { duration: number; loop: boolean; onTick: (t: number) => void; onEnd?: () => void; step?: number }) {}
  get running() { return this.timer !== null; }
  /** Wall milliseconds between ticks. */
  get interval() { return Math.max(16, ((this.opts.step ?? 40) * PACE) / (this.speed || 1)); }
  /**
   * Wall milliseconds until t crosses the next step boundary (+1 ms of slack). Waking exactly one interval later
   * instead would sometimes land a hair short of the boundary (timer and performance.now() granularity), so the
   * step-bucketed renderers would skip that tick and the film would stutter by a whole step.
   */
  private get wait() {
    const step = this.opts.step ?? 40;
    const left = (Math.floor(this.t / step) + 1) * step - this.t;
    return Math.max(4, Math.ceil((left * PACE) / (this.speed || 1)) + 1);
  }
  play() {
    if (this.timer || typeof window === "undefined") return;
    this.last = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = Math.min(Math.max(100, 2 * this.interval), now - this.last); // never jump after a stall
      this.last = now;
      let next = this.t + (dt * this.speed) / PACE;
      if (next >= this.opts.duration) {
        this.opts.onEnd?.();
        if (!this.opts.loop) { this.t = this.opts.duration; this.opts.onTick(this.t); this.timer = null; return; }
        next = 0;
      }
      this.t = next;
      this.opts.onTick(next);
      this.timer = setTimeout(tick, this.wait);
    };
    this.timer = setTimeout(tick, this.wait);
  }
  pause() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  seek(t: number) { this.t = Math.max(0, Math.min(this.opts.duration, t)); this.opts.onTick(this.t); }
}
