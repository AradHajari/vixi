// Small per-device preference (not synced to the account): persisted in the cache store, observable from React.
import { useSyncExternalStore } from "react";
import { cacheStore } from "./storage";

export function devicePref<T>(key: string, parse: (raw: unknown) => T) {
  let value = parse(null);
  // A set()/reset() made before the stored value loads wins: the late load must not overwrite it.
  let touched = false;
  const listeners = new Set<() => void>();
  const loaded = cacheStore.get<unknown>(key).then((raw) => {
    if (touched) return;
    value = parse(raw);
    listeners.forEach((l) => l());
  });
  const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
  return {
    get: () => value,
    ready: () => loaded,
    set(next: T) { touched = true; value = next; void cacheStore.set(key, next); listeners.forEach((l) => l()); },
    /** Back to defaults and forget it on disk (sign-out). */
    async reset() { touched = true; value = parse(null); await cacheStore.remove(key); listeners.forEach((l) => l()); },
    subscribe,
    use: () => useSyncExternalStore(subscribe, () => value, () => value),
  };
}
