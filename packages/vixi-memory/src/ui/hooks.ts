import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import type { MemoryClient } from "./client.ts";
import { errorMessage } from "./format.ts";
import type { Translate } from "./labels.ts";

export interface AppContextValue {
  readonly client: MemoryClient;
  readonly t: Translate;
  /** Bumps on every store change; loaders list it as a dependency to refetch. */
  readonly revision: number;
  readonly refresh: () => void;
  readonly report: (error: unknown) => void;
  readonly onOpenThread: ((threadId: string) => void) | undefined;
}

export const AppContext = createContext<AppContextValue | null>(null);

export const useApp = (): AppContextValue => {
  const value = useContext(AppContext);
  if (value === null) throw new Error("Memory UI component rendered outside <MemoryApp>");
  return value;
};

const COALESCE_MS = 100;

/** One revision counter fed by the client's change feed and local writes, coalesced to ≤1 per 100ms. */
export function useChangeRevision(client: MemoryClient): readonly [number, () => void] {
  const [revision, setRevision] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bump = useCallback(() => {
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setRevision((value) => value + 1);
    }, COALESCE_MS);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the client's change-feed subscription while mounted
  useEffect(() => {
    const unsubscribe = client.subscribe(bump);
    return () => {
      unsubscribe();
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [client, bump]);
  return [revision, bump];
}

export interface Loaded<T> {
  readonly data: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
}

const sameDeps = (a: ReadonlyArray<unknown> | null, b: ReadonlyArray<unknown>) =>
  a !== null && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

/** Runs `load` whenever `deps` change; keeps the previous data while a refetch is in flight. */
export function useLoader<T>(load: () => Promise<T>, deps: ReadonlyArray<unknown>): Loaded<T> {
  const [state, setState] = useState<{
    readonly data: T | undefined;
    readonly error: string | null;
    readonly settled: ReadonlyArray<unknown> | null;
  }>({ data: undefined, error: null, settled: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches from the MemoryClient connection whenever the inputs (or the change-feed revision) move
  useEffect(() => {
    let live = true;
    load().then(
      (data) => {
        if (live) setState({ data, error: null, settled: deps });
      },
      (error: unknown) => {
        if (live)
          setState((previous) => ({ ...previous, error: errorMessage(error), settled: deps }));
      },
    );
    return () => {
      live = false;
    };
  }, deps);
  return { data: state.data, error: state.error, loading: !sameDeps(state.settled, deps) };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that trails keystrokes so the list is not refetched per character
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** Closes a popover on Escape or a pointer press outside `ref`. */
export function useDismiss(
  ref: React.RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document key and pointer listeners while the popover is open
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointer = (event: PointerEvent) => {
      if (ref.current !== null && !ref.current.contains(event.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [ref, open, close]);
}

/** Re-renders every `ms` so relative times ("2 min. ago") stay honest. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock timer so relative times age while mounted
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
