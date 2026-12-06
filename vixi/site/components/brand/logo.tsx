/**
 * The Vixi AI wordmark and symbol, drawn inline so they follow the theme: letters and squares in --logo-ink
 * (black on light, white on dark), the star always --logo-star (red). Geometry from vixi/brand/logo/*.svg.
 */
const SQUARES =
  "M30 0H94A30 30 0 0 1 124 30V94A30 30 0 0 1 94 124H30A30 30 0 0 1 0 94V30A30 30 0 0 1 30 0ZM322 0H386A30 30 0 0 1 416 30V94A30 30 0 0 1 386 124H322A30 30 0 0 1 292 94V30A30 30 0 0 1 322 0ZM30 292H94A30 30 0 0 1 124 322V386A30 30 0 0 1 94 416H30A30 30 0 0 1 0 386V322A30 30 0 0 1 30 292ZM322 292H386A30 30 0 0 1 416 322V386A30 30 0 0 1 386 416H322A30 30 0 0 1 292 386V322A30 30 0 0 1 322 292Z";
const STAR =
  "M145 21L197.58 177.06A11 11 0 0 0 218.42 177.06L271 21L271 94A51 51 0 0 0 322 145L395 145L238.94 197.58A11 11 0 0 0 238.94 218.42L395 271L322 271A51 51 0 0 0 271 322L271 395L218.42 238.94A11 11 0 0 0 197.58 238.94L145 395L145 322A51 51 0 0 0 94 271L21 271L177.06 218.42A11 11 0 0 0 177.06 197.58L21 145L94 145A51 51 0 0 0 145 94L145 21Z";
const LETTERS = "M0 4L116 4L252 326.6L388 4L504 4L332 412L172 412ZM568 4L672 4L672 412L568 412ZM1216 4L1320 4L1320 412L1216 412Z";

/** The wordmark; `size` is its height in px (header 20, footer 18). */
export function Logo({ size = 20, label = "Vixi AI", className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 1320 416" height={size} width={(size * 1320) / 416} role="img" aria-label={label} className={className}>
      <path fill="var(--logo-ink)" d={LETTERS} />
      <g transform="translate(736 0)">
        <path fill="var(--logo-ink)" d={SQUARES} />
        <path fill="var(--logo-star)" d={STAR} />
      </g>
    </svg>
  );
}

/** The symbol alone (the brand icon). */
export function Mark({ size = 24, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg viewBox="0 0 416 416" height={size} width={size} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={className}>
      <path fill="var(--logo-ink)" d={SQUARES} />
      <path fill="var(--logo-star)" d={STAR} />
    </svg>
  );
}
