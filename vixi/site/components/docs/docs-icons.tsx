import { cx } from "@/lib/cx";

/** Small UI glyphs used only by the docs and legal chrome (16-unit grid). */
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const GLYPHS = {
  chevron: <path {...S} d="m6 3.5 4.5 4.5L6 12.5" />,
  arrow: <path {...S} d="M3 8h10M9 4l4 4-4 4" />,
  menu: <path {...S} d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  close: <path {...S} d="m4 4 8 8M12 4l-8 8" />,
  search: <><circle {...S} cx="7" cy="7" r="4.5" /><path {...S} d="m13.5 13.5-3.3-3.3" /></>,
  list: <path {...S} d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />,
  link: <path {...S} d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.7.7M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.7-.7" />,
  info: <><circle {...S} cx="8" cy="8" r="6" /><path {...S} d="M8 7.2v3.6M8 5h.01" /></>,
  copy: <><rect {...S} x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path {...S} d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>,
  check: <path {...S} d="m3.5 8.4 2.9 2.9 6.1-6.6" />,
} as const;
export type GlyphName = keyof typeof GLYPHS;

export function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-4 shrink-0", className)} aria-hidden focusable="false">
      {GLYPHS[name]}
    </svg>
  );
}
