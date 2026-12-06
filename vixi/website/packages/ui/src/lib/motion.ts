/** Smooth scrolling for programmatic jumps (`scrollIntoView`, `scrollTo`): instant when the person asked for reduced motion
 *  (the global CSS switch does not reach an explicit `behavior: "smooth"`). */
export const scrollBehavior = (): ScrollBehavior =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
