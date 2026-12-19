/** Bi-temporal validity: a memory was true at `asOf` iff validFrom ≤ asOf < validTo. */
export const isValidAt = (
  memory: { readonly validFrom: number; readonly validTo: number | null },
  asOf: number,
): boolean => memory.validFrom <= asOf && (memory.validTo === null || asOf < memory.validTo);

export interface TimelineBuckets {
  readonly start: number;
  readonly end: number;
  readonly size: number;
  readonly counts: ReadonlyArray<number>;
  readonly max: number;
}

const MIN_SPAN = 60_000;

/** Histogram of `times` over [min, max(max, until)]; null when there is nothing to draw. */
export const bucketTimes = (
  times: ReadonlyArray<number>,
  count: number,
  until?: number,
): TimelineBuckets | null => {
  if (times.length === 0 || count < 1) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const time of times) {
    start = Math.min(start, time);
    end = Math.max(end, time);
  }
  end = Math.max(end, until ?? end, start + MIN_SPAN);
  const size = (end - start) / count;
  const counts = Array.from({ length: count }, () => 0);
  for (const time of times) {
    const index = Math.min(count - 1, Math.floor((time - start) / size));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return { start, end, size, counts, max: Math.max(...counts) };
};
