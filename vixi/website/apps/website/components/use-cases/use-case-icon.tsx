import type { ReactNode } from "react";
import type { UseCaseSlug } from "@vixi/ui/lib/brand";
import { cx } from "@vixi/ui/lib/cx";

/** 24×24 line glyphs, one per use case. Used in card grids instead of a mascot per card. */
export const USE_CASE_PATHS: Record<UseCaseSlug, ReactNode> = {
  coding: <><path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4" /><path d="m13.2 5.5-2.4 13" /></>,
  email: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.4" /><path d="m4.5 7.5 7.5 5.5 7.5-5.5" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2.4" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /><path d="M8 13.5h2M14 13.5h2M8 16.5h2" /></>,
  slack: <><path d="M5 18.5V6.8A2.3 2.3 0 0 1 7.3 4.5h9.4A2.3 2.3 0 0 1 19 6.8v6.4a2.3 2.3 0 0 1-2.3 2.3H8.5z" /><path d="M8.5 9h7M8.5 12h4.5" /></>,
  travel: <path d="M21 12.5 13.5 9V5a1.5 1.5 0 0 0-3 0v4L3 12.5v2l7.5-2v4.2L8 18.5V20l4-1 4 1v-1.5l-2.5-1.8v-4.2l7.5 2z" />,
  payments: <><rect x="3.5" y="6" width="17" height="12" rx="2.4" /><path d="M3.5 10h17M7 14.5h4" /></>,
  github: <><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="8" r="2" /><path d="M7 8v8M17 10c0 4-4 3.5-8.6 6.6" /></>,
  // a brain: two hemispheres and a centre fold
  memory: <><path d="M12 5.2a2.9 2.9 0 1 0-5.8.1 3.9 3.9 0 0 0-2.4 5.6 3.9 3.9 0 0 0 .5 6.4A3.9 3.9 0 1 0 12 18z" /><path d="M12 5.2a2.9 2.9 0 1 1 5.8.1 3.9 3.9 0 0 1 2.4 5.6 3.9 3.9 0 0 1-.5 6.4A3.9 3.9 0 1 1 12 18z" /><path d="M12 5.2V18M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4M6.4 6.7a2.9 2.9 0 0 1-.2-1.4M17.6 6.7a2.9 2.9 0 0 0 .2-1.4M4.3 17.3a3.9 3.9 0 0 0 1.8.5M19.7 17.3a3.9 3.9 0 0 1-1.8.5" /></>,
  devices: <><rect x="3" y="5" width="13" height="9.5" rx="1.6" /><path d="M1.8 17.5h15.4" /><rect x="17.5" y="8" width="4.5" height="10" rx="1.3" /></>,
  shopping: <><path d="M5 8h14l-1.2 11a1.6 1.6 0 0 1-1.6 1.5H7.8A1.6 1.6 0 0 1 6.2 19z" /><path d="M9 10V7a3 3 0 0 1 6 0v3" /></>,
};

/** A line glyph on a mist tile. It eases to iris (240 ms) when it, or the card or link it sits in, is hovered (.icon-tile). */
export function UseCaseIcon({ slug, className }: { slug: UseCaseSlug; className?: string }) {
  return (
    <span aria-hidden className={cx("icon-tile icon-tile-soft inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-mist text-ink", className)}>
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{USE_CASE_PATHS[slug]}</svg>
    </span>
  );
}
