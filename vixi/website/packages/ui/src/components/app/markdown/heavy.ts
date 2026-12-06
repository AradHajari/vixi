/// <reference path="../../../types/katex-mhchem.d.ts" />
// The two heavy rehype plugins (KaTeX math with mhchem, highlight.js code) load on their own, off the app's first load:
// a block that needs one asks for it (and re-renders when it lands), and the app fetches them once it is idle, so they
// are normally there before the first reply. Until then math shows as its source and code as plain text.
import { useEffect, useSyncExternalStore } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Plugin = any;
export interface HeavyPlugins { katex: Plugin; highlight: Plugin }

let heavy: HeavyPlugins | null = null;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();

export function loadHeavy(): Promise<void> {
  loading ??= Promise.all([
    import("rehype-katex"),
    import("rehype-highlight"),
    // Registers \ce / \pu (mhchem) on the shared katex instance rehype-katex renders with, so chemistry prints upright.
    import("katex/contrib/mhchem"),
  ]).then(([k, h]) => {
    heavy = {
      katex: [k.default, { throwOnError: false, strict: "ignore", errorColor: "var(--danger)" }],
      highlight: [h.default, { detect: false }],
    };
    for (const f of subs) f();
  }, (e) => { loading = null; throw e; });
  return loading;
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snap = () => heavy;

/** Math or a fenced code block: the only things the heavy plugins touch. A lone price ("$5 or $10") is not math. */
export const needsHeavy = (md: string) =>
  md.includes("```") || md.includes("~~~") || md.includes("$$") || /\$[^\s$][^$\n]*[^\s$]\$(?!\d)|\$[^\s$]\$(?!\d)/.test(md);

/** The heavy plugins once loaded (null before); `need` starts the load. */
export function useHeavy(need: boolean): HeavyPlugins | null {
  const h = useSyncExternalStore(subscribe, snap, snap);
  useEffect(() => { if (need && !heavy) void loadHeavy().catch(() => undefined); }, [need]);
  return h;
}

// Fetch them as soon as the app is idle (this module loads with the first chat view), so the first reply with math or
// code renders at once instead of showing source and then swapping.
if (typeof window !== "undefined") {
  const idle = (window as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  setTimeout(() => { const go = () => void loadHeavy().catch(() => undefined); if (idle) idle(go, { timeout: 2_000 }); else go(); }, 300);
}
