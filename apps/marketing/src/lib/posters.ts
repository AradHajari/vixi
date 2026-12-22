/** The widths `scripts/stage-posters.mjs` makes of each film's poster. */
export const POSTER_WIDTHS = [480, 768, 1120, 1440] as const;

export const posterFile = (name: string, width: number, format: "avif" | "webp") =>
  `posters/${name}-${width}.${format}`;
