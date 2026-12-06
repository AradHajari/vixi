import { Icon, ICONS, type IconName } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";

/** Extra line glyphs for the company pages, drawn on the same 24-unit grid as components/marketing/icons.tsx. */
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const EXTRA = {
  bell: <path {...S} d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14zM10 20.5a2.2 2.2 0 0 0 4 0" />,
  image: <><rect {...S} x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle {...S} cx="9" cy="9.5" r="1.6" /><path {...S} d="m4.5 17.5 5-5 4 4 2.5-2.5 3.5 3.5" /></>,
  plug: <path {...S} d="M9 3.5v4M15 3.5v4M7 7.5h10v3.5a5 5 0 0 1-10 0zM12 16v4.5" />,
  bulb: <path {...S} d="M9.5 17.5h5M10 20.5h4M8.6 14.5A6 6 0 1 1 15.4 14.5c-.6.5-.9 1.2-.9 2v1h-5v-1c0-.8-.3-1.5-.9-2z" />,
  note: <><path {...S} d="M6 3.5h9l3.5 3.5v13.5H6z" /><path {...S} d="M14.5 3.5V7.5h4M9 12h6M9 15.5h6" /></>,
  play: <><rect {...S} x="3" y="5.5" width="18" height="13" rx="3" /><path {...S} d="m10.2 9.4 4.4 2.6-4.4 2.6z" /></>,
  tag: <><path {...S} d="M3.5 12.3V4.5a1 1 0 0 1 1-1h7.8l8.2 8.2a1.4 1.4 0 0 1 0 2l-6.8 6.8a1.4 1.4 0 0 1-2 0z" /><circle {...S} cx="8" cy="8" r="1.4" /></>,
  link: <path {...S} d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" />,
  sliders: <path {...S} d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4" />,
  database: <><ellipse {...S} cx="12" cy="6" rx="7" ry="2.6" /><path {...S} d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" /></>,
  pulse: <path {...S} d="M3 12h4l2.2-5.5 4 11 2.3-5.5H21" />,
  x: <path {...S} d="m7 7 10 10M17 7 7 17" />,
} as const;

export type GlyphName = keyof typeof EXTRA | IconName;

export function Glyph({ name, className, label }: { name: GlyphName; className?: string; label?: string }) {
  if (name in ICONS) return <Icon name={name as IconName} className={className} label={label} />;
  return (
    <svg viewBox="0 0 24 24" className={cx("size-6 shrink-0", className)} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      {EXTRA[name as keyof typeof EXTRA]}
    </svg>
  );
}

/** A glyph on the small rounded hairline tile (same look as IconTile). */
export function GlyphTile({ name, size = 40, className }: { name: GlyphName; size?: number; className?: string }) {
  return (
    <span className={cx("icon-tile shrink-0 rounded-[12px] bg-paper text-ink", className)} style={{ width: size, height: size }}>
      <Glyph name={name} className="size-[18px]" />
    </span>
  );
}
