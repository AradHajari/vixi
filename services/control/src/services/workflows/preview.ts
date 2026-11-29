/** One `show` entry of an approval: where it came from and what it evaluated to. */
export interface ShownValue { key: string; path: string; value: unknown }

const same = (a: unknown, b: unknown) => a !== null && a !== undefined && JSON.stringify(a) === JSON.stringify(b);

/**
 * Builds the approval preview from what the covered notifications will send (`sent`: to, subject, message) and the
 * approval's own `show` entries. No counters: an entry that repeats something already in the preview (same value) is
 * dropped, an entry whose name is taken by a different value is named by its full path. Order: show entries (in config
 * order), then what will be sent. Values are compared before redaction.
 */
export function mergePreview(sent: Record<string, unknown>, shown: ShownValue[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const taken = (k: string) => k in out || k in sent;
  for (const s of shown) {
    const v = s.value === undefined ? null : s.value;
    if (Object.values(sent).some((x) => same(v, x)) || Object.values(out).some((x) => same(v, x))) continue;
    const key = !taken(s.key) ? s.key : !taken(s.path) ? s.path : null;
    if (key !== null) out[key] = v;
  }
  return { ...out, ...sent };
}
