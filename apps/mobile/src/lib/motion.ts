// Reduced motion: with Android "Remove animations" (animator scale 0) Reanimated layout animations can stay
// stuck at their initial frame (opacity 0), leaving screens blank. Skip them entirely in that case.
// Not a real hook: Reanimated reads the system setting once at startup and returns that constant, so it is imported
// under a non-hook name and read once at module level.
import { Easing, useReducedMotion as reducedMotionAtStartup } from "react-native-reanimated";
import { motionScale } from "@/lib/motionScale";

export const REDUCED_MOTION = reducedMotionAtStartup();

/** Use for `entering` / `exiting` / `layout` props. */
export const motion = <T,>(animation: T): T | undefined => (REDUCED_MOTION ? undefined : animation);

/** The system's timings (theme.ts `motionScale`): 120 press, 200 toggles and menus, 320 sheets and reveals, 480 hero moments. */
export const DURATION = { fast: motionScale.t1, base: motionScale.t2, slow: motionScale.t3, hero: motionScale.t4 } as const;
/** Springs: `pop` for small things (send, checks, toggles), `sheet` for sheets and the drawer, `press` for press feedback. */
export const SPRING = { pop: motionScale.spring, sheet: motionScale.sheet, press: motionScale.press } as const;
/** Arrive with `easeOut`, leave with `easeIn` (and a shorter time). */
export const easeOut = Easing.bezier(...motionScale.out);
export const easeIn = Easing.bezier(...motionScale.in);
/** Delay for the n-th item of a list that staggers in (40 ms apart, capped at 8). */
export const staggerDelay = (i: number) => Math.min(i, 8) * motionScale.stagger;
