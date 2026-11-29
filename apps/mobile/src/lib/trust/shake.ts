// Shake detection (pure): feed accelerometer samples (in g, gravity included); it says when the phone was shaken.
// A shake is several hard direction changes within a short window: resting, walking and a single bump do not count.
export interface Sample { x: number; y: number; z: number; t: number }
export interface ShakeOptions {
  /** Change in acceleration between samples (g) that counts as a jolt. */
  threshold: number;
  /** Jolts needed inside `windowMs`. */
  jolts: number;
  windowMs: number;
  /** After a shake, ignore further ones for this long. */
  cooldownMs: number;
}
export const SHAKE_DEFAULTS: ShakeOptions = { threshold: 1.6, jolts: 4, windowMs: 1200, cooldownMs: 4000 };

export function createShakeDetector(onShake: () => void, opts: Partial<ShakeOptions> = {}) {
  const o = { ...SHAKE_DEFAULTS, ...opts };
  let last: Sample | null = null;
  let joltTimes: number[] = [];
  let lastDir = 0;
  let quietUntil = 0;
  return {
    /** Returns true when this sample completed a shake. */
    push(s: Sample): boolean {
      const prev = last;
      last = s;
      if (!prev || s.t < quietUntil) return false;
      const dx = s.x - prev.x, dy = s.y - prev.y, dz = s.z - prev.z;
      const mag = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (mag < o.threshold) return false;
      // Dominant axis direction; a shake alternates, so a jolt in the same direction as the last does not add up.
      const axis = Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) >= Math.abs(dz) ? dx : Math.abs(dy) >= Math.abs(dz) ? dy : dz;
      const dir = axis >= 0 ? 1 : -1;
      if (dir === lastDir && joltTimes.length) return false;
      lastDir = dir;
      joltTimes = [...joltTimes.filter((t) => s.t - t <= o.windowMs), s.t];
      if (joltTimes.length < o.jolts) return false;
      joltTimes = []; lastDir = 0; quietUntil = s.t + o.cooldownMs;
      onShake();
      return true;
    },
    reset() { last = null; joltTimes = []; lastDir = 0; },
  };
}
