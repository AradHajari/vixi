/** Seeded randomness only. Nothing in the benchmark may read `Math.random` or the wall clock. */
export type Rng = () => number;

/** mulberry32. */
export const seededRng = (seed: number): Rng => {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

export const hashSeed = (text: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
};

/** An independent stream per name, so adding a draw in one place never shifts another. */
export const stream = (seed: number, name: string): Rng => seededRng(hashSeed(`${seed}/${name}`));

export const between = (rng: Rng, low: number, high: number): number => low + rng() * (high - low);

export const intBetween = (rng: Rng, low: number, high: number): number =>
  Math.floor(between(rng, low, high + 1));

export const pick = <T>(rng: Rng, items: ReadonlyArray<T>): T =>
  items[Math.floor(rng() * items.length)]!;

export const shuffle = <T>(rng: Rng, items: ReadonlyArray<T>): Array<T> => {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rng() * (index + 1));
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
};

export const pickWeighted = <T>(
  rng: Rng,
  items: ReadonlyArray<T>,
  weightOf: (item: T) => number,
): T | undefined => {
  let total = 0;
  for (const item of items) total += weightOf(item);
  if (total <= 0) return undefined;
  let left = rng() * total;
  for (const item of items) {
    left -= weightOf(item);
    if (left < 0) return item;
  }
  return items.at(-1);
};
