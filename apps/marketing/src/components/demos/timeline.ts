/**
 * The clock behind the scripted demos. Every demo is a pure function of `t`, in script milliseconds.
 * The clock advances once per 40 ms step on a timer and CSS transitions smooth the rest, so React
 * renders at most 18 times a second and not at all between steps.
 */

/** 0..1 progress of `t` between `from` and `to`, easing out. */
export function ease(t: number, from: number, to: number): number {
  const progress = Math.min(1, Math.max(0, (t - from) / (to - from)));
  return 1 - (1 - progress) ** 3;
}

/** Text typed at `cps` characters a second from `at`. */
export function typed(text: string, t: number, at: number, cps: number): string {
  return t < at ? "" : text.slice(0, Math.floor(((t - at) / 1000) * cps));
}

export const typedEnd = (text: string, at: number, cps: number): number =>
  at + Math.ceil((text.length / cps) * 1000);

/** Streams word by word, or by character for text without spaces (Chinese, Japanese). */
export function streamed(text: string, t: number, at: number, wps: number): string {
  if (t < at) return "";
  const parts = text.split(/(\s+)/);
  if (parts.length < 4) return typed(text, t, at, wps * 3);
  const count = Math.floor(((t - at) / 1000) * wps) * 2;
  return parts.slice(0, count).join("");
}

/** One script millisecond lasts this many real ones, so every message can be read. */
export const PACE = 1.4;
/** While the mouse is over a demo it slows down instead of stopping. */
const HOVER_SPEED = 0.75;
const STEP = 40;

export function bindHoverSpeed(element: Element, set: (speed: number) => void): () => void {
  const enter = (event: Event) => {
    if ((event as PointerEvent).pointerType === "mouse") set(HOVER_SPEED);
  };
  const leave = () => set(1);
  element.addEventListener("pointerenter", enter);
  element.addEventListener("pointerleave", leave);
  return () => {
    element.removeEventListener("pointerenter", enter);
    element.removeEventListener("pointerleave", leave);
  };
}

export class Clock {
  t = 0;
  private speed = 1;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = 0;
  private readonly onTick: (t: number) => void;
  /** Called at `duration`; the clock then stops until something seeks it. */
  private onEnd: () => void = () => {};
  private duration: number;

  constructor(duration: number, onTick: (t: number) => void) {
    this.duration = duration;
    this.onTick = onTick;
  }

  configure(duration: number, onEnd: () => void): void {
    this.duration = duration;
    this.onEnd = onEnd;
  }

  setSpeed(speed: number): void {
    this.speed = speed;
  }

  /** Real milliseconds until `t` crosses the next step, plus one of slack for timer rounding. */
  private get wait(): number {
    const left = (Math.floor(this.t / STEP) + 1) * STEP - this.t;
    return Math.max(4, Math.ceil((left * PACE) / this.speed) + 1);
  }

  play(): void {
    if (this.timer !== undefined) return;
    this.last = performance.now();
    const tick = () => {
      this.timer = undefined;
      const now = performance.now();
      // A stalled tab resumes where it was instead of jumping ahead.
      const elapsed = Math.min(150, now - this.last);
      this.last = now;
      this.t = Math.min(this.duration, this.t + (elapsed * this.speed) / PACE);
      this.timer = setTimeout(tick, this.wait);
      if (this.t >= this.duration) this.onEnd();
      else this.onTick(this.t);
    };
    this.timer = setTimeout(tick, this.wait);
  }

  pause(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  seek(t: number): void {
    this.t = Math.max(0, Math.min(this.duration, t));
    this.onTick(this.t);
  }
}
