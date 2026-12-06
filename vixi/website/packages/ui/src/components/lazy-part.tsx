"use client";
// Parts of the app split out of the first-load bundle (sf3-bundle): a tool card, a side pane, a modal. Each one loads
// the first time it renders, inside its own Suspense (the fallback is the part's skeleton, never the whole page), and
// all of them are fetched on idle once the chat is interactive (prefetchParts), so opening one later is instant.
import { Suspense, lazy, useState, type ComponentType, type ReactNode } from "react";

const loaders: (() => Promise<unknown>)[] = [];
let started = false;

/** `soon`: start loading right after the first load (not on idle): for parts nearly every screen shows soon after, like the reply renderer. */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>, fallback: ReactNode | ((p: P) => ReactNode) = null, opts: { soon?: boolean } = {}): ComponentType<P> {
  let done: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const get = () => (pending ??= load().then((c) => (done = c), (e) => { pending = null; throw e; }));
  const Lazy = lazy(async () => ({ default: await get() }));
  loaders.push(get);
  if (started) idle(() => void get().catch(() => {}));
  else if (opts.soon && typeof window !== "undefined") setTimeout(() => void get().catch(() => {}), 0);
  function Part(props: P) {
    // Loaded already (idle prefetch): render it directly, no fallback frame. Fixed per instance so it never remounts.
    const [Direct] = useState(() => done);
    if (Direct) return <Direct {...props} />;
    return <Suspense fallback={typeof fallback === "function" ? (fallback as (p: P) => ReactNode)(props) : fallback}><Lazy {...props} /></Suspense>;
  }
  return Part;
}

const idle = (f: () => void) => {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(f, { timeout: 4000 }); else setTimeout(f, 1500);
};

/** Fetch every split part in the background, a few at a time on idle (call once the chat is interactive). */
export function prefetchParts() {
  if (started || typeof window === "undefined") return;
  started = true;
  const queue = [...loaders];
  const next = () => idle(() => {
    const batch = queue.splice(0, 4);
    if (!batch.length) return;
    void Promise.allSettled(batch.map((g) => g())).then(next);
  });
  next();
}

/** Load every split part now (tests and server renders that need the real parts, not their fallbacks). */
export function loadParts(): Promise<unknown> {
  return Promise.all(loaders.map((g) => g()));
}
