// The motion scale on its own (no React Native import), so lib/motion.ts and its tests load without the theme.
/**
 * Motion: `--t-1` 120 (press), `--t-2` 200 (toggles, menus), `--t-3` 320 (sheets, pages, reveals), `--t-4` 480 (hero only).
 * Curves as bezier points (lib/motion.ts turns them into Reanimated easings): arrive with `out`, leave with `in`;
 * small things pop with `spring`, sheets rise with `sheet`.
 */
export const motionScale = {
  t1: 120, t2: 200, t3: 320, t4: 480,
  out: [0.2, 0.8, 0.2, 1] as const,
  in: [0.4, 0, 1, 1] as const,
  spring: { damping: 14, stiffness: 260, mass: 0.8 },
  sheet: { damping: 28, stiffness: 300, mass: 0.9 },
  press: { damping: 20, stiffness: 400 },
  /** Press scale: 0.97 for buttons and rows, 0.92 for round icon controls. */
  pressScale: 0.97, pressScaleRound: 0.92,
  /** List items arrive 40 ms apart, capped at 8. */
  stagger: 40,
} as const;
