/**
 * One clock for every endless "working" animation (the sheen on status lines and skeletons, the caret and dot breathing,
 * the spinners). A CSS animation starts at 0 when its element mounts, and a streamed turn mounts these all the time (a new
 * step label, the line moving between the message and its tool group, the caret re-created with each chunk), so each mount
 * made the light jump back to the start and the owner saw the loading animation "break up" (2026-11-24).
 * Fix: when one of them starts, its start time is set to the document timeline's origin, so its phase is the page clock
 * modulo its period: any element that appears joins the others where they are, and a re-mount continues, never restarts.
 * Transform/opacity animations stay compositor-driven; this only moves where they begin. Reduced motion has no animation to align.
 */
export const SHARED_CLOCK_ANIMATIONS = new Set(["vx-sheen", "vx-breathe", "vx-spin", "ct-pulse"]);

/** Elements that carry one of these (the status sheen, the streaming caret). */
const LIVE_SELECTOR = ".vx-sheen, .md-caret, .ct-mark-spin, .spinner, .ws-spin, .cmp-ring-spin";

/** Puts an endless shared-clock animation on the page clock. Returns whether it was moved. */
export function alignToClock(a: Pick<Animation, "startTime"> & { effect?: AnimationEffect | null }, name: string | undefined): boolean {
  if (!name || !SHARED_CLOCK_ANIMATIONS.has(name)) return false;
  if (a.effect?.getTiming?.().iterations !== Infinity) return false;
  a.startTime = 0;
  // An engine may start a pending animation after this and overwrite the start time: check again once the frame has begun.
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => { if (a.startTime !== 0 && a.startTime !== null) a.startTime = 0; });
  return true;
}

/** Once per page: aligns every shared-clock animation as it starts. */
export function installSharedClock(doc: Document | undefined = typeof document === "undefined" ? undefined : document): () => void {
  const d = doc as (Document & { __sharedClock?: boolean }) | undefined;
  if (!d || d.__sharedClock || typeof d.addEventListener !== "function") return () => undefined;
  d.__sharedClock = true;
  const onStart = (e: Event) => {
    const { animationName } = e as AnimationEvent;
    if (!animationName || !SHARED_CLOCK_ANIMATIONS.has(animationName)) return;
    const el = e.target as Element | null;
    for (const a of el?.getAnimations?.() ?? []) alignToClock(a, (a as Animation & { animationName?: string }).animationName);
  };
  d.addEventListener("animationstart", onStart, true);
  // The animation start event arrives a frame late; align at insertion too (a microtask after React commits, before the first paint).
  const align = (el: Element) => { for (const a of el.getAnimations?.() ?? []) alignToClock(a, (a as Animation & { animationName?: string }).animationName); };
  const mo = typeof MutationObserver === "function" && d.documentElement ? new MutationObserver((records) => {
    for (const r of records) for (const n of Array.from(r.addedNodes)) {
      if (n.nodeType !== 1) continue;
      const el = n as Element;
      if (el.matches?.(LIVE_SELECTOR)) align(el);
      else if (el.querySelector?.(LIVE_SELECTOR)) el.querySelectorAll(LIVE_SELECTOR).forEach(align);
    }
  }) : null;
  mo?.observe(d.documentElement, { childList: true, subtree: true });
  return () => { d.removeEventListener("animationstart", onStart, true); mo?.disconnect(); d.__sharedClock = false; };
}
