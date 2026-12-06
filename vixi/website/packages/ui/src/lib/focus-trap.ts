// Tab stays inside a modal surface (a full-screen dialog): from its last control Tab goes to the first, Shift+Tab the
// other way, and focus that somehow left is brought back. Pure DOM, no React: call it from a keydown listener.
const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** The controls Tab can reach inside `root`, in order (hidden ones left out). */
export function tabbable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === root.ownerDocument.activeElement);
}

/** Handles one Tab keydown for `root`. True when it moved focus itself (the event was prevented). */
export function trapTab(root: HTMLElement, e: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">): boolean {
  if (e.key !== "Tab") return false;
  const els = tabbable(root);
  const active = root.ownerDocument.activeElement as HTMLElement | null;
  if (!els.length) { e.preventDefault(); root.focus(); return true; }
  const first = els[0]!, last = els[els.length - 1]!;
  const inside = !!active && root.contains(active);
  if (e.shiftKey && (active === first || active === root || !inside)) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && (active === last || !inside)) { e.preventDefault(); first.focus(); return true; }
  return false;
}
