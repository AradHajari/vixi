export const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Calls `onFrame` with eased progress until it reaches 1, then stops requesting frames. Jumps
 * straight to the end under reduced motion. Returns a cancel function.
 */
export const tween = (
  duration: number,
  onFrame: (progress: number) => void,
  onDone?: () => void,
): (() => void) => {
  if (duration <= 0 || prefersReducedMotion()) {
    onFrame(1);
    onDone?.();
    return () => {};
  }
  const startedAt = performance.now();
  let frame = 0;
  const tick = () => {
    const progress = Math.min(1, (performance.now() - startedAt) / duration);
    frame = progress < 1 ? requestAnimationFrame(tick) : 0;
    onFrame(easeInOut(progress));
    if (progress >= 1) onDone?.();
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
};
