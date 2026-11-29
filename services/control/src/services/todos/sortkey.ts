// Fractional sort keys (base62 strings, compared bytewise like Postgres "C" collation / JS <): a key strictly between
// any two, so reordering writes one row. Keys never end in "0", so there is always room before/after.
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
const idx = (c: string) => DIGITS.indexOf(c);

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`sort key ${a} >= ${b}`);
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? idx(a[0]!) : 0;
  const db = b !== null ? idx(b[0]!) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** A key strictly between `a` (null = start) and `b` (null = end). */
export function keyBetween(a: string | null | undefined, b: string | null | undefined): string {
  return midpoint(a ?? "", b ?? null);
}
