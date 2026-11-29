/** The visible toast stack: at most 3; a toast with a `key` replaces the one with the same key that is still showing. */
export const MAX_TOASTS = 3;

export function pushToast<T extends { key?: string }>(list: readonly T[], next: T): T[] {
  const at = next.key ? list.findIndex((x) => x.key === next.key) : -1;
  if (at >= 0) return list.map((x, i) => (i === at ? next : x));
  return [...list.slice(-(MAX_TOASTS - 1)), next];
}
