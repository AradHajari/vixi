/* eslint-disable @next/next/no-img-element -- SVG logos from vixi/brand/logo, no optimisation needed */

/** The Vixi AI wordmark; `size` is its height in px. Swaps to the dark variant with the theme. */
export function Wordmark({ size = 20 }: { size?: number }) {
  const width = Math.round((size * 1320) / 416);
  return (
    <span className="inline-flex" style={{ height: size }}>
      <img src="/brand/vixi-wordmark-color.svg" alt="Vixi AI" width={width} height={size} className="logo-on-light" />
      <img src="/brand/vixi-wordmark-color-dark.svg" alt="Vixi AI" width={width} height={size} className="logo-on-dark" />
    </span>
  );
}

/** The Vixi AI symbol (the X mark) on its own. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex" style={{ height: size }}>
      <img src="/brand/vixi-mark-color.svg" alt="Vixi AI" width={size} height={size} className="logo-on-light" />
      <img src="/brand/vixi-mark-color-dark.svg" alt="Vixi AI" width={size} height={size} className="logo-on-dark" />
    </span>
  );
}
