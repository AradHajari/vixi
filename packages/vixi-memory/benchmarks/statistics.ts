/** Two-sided 95% Student t, by degrees of freedom; seeds are few, so the normal 1.96 would lie. */
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
];

export interface Summary {
  readonly n: number;
  readonly mean: number;
  readonly std: number;
  /** Half-width of the 95% confidence interval of the mean; 0 for a single seed. */
  readonly ci95: number;
}

export const summarize = (values: ReadonlyArray<number>): Summary => {
  const n = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const std =
    n < 2 ? 0 : Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1));
  return { n, mean, std, ci95: n < 2 ? 0 : ((T95[n - 2] ?? 1.96) * std) / Math.sqrt(n) };
};

export const percentile = (values: ReadonlyArray<number>, share: number): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;
};

export const round = (value: number, digits = 6): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};
