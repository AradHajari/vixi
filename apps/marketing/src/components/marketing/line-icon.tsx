import type { ReactNode } from "react";

import { cx } from "../../ui/cx";

/** 24×24 line glyphs for features and pages. */
const PATHS = {
  dial: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 12 16 8" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  coding: <path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.2 5.5l-2.4 13" />,
  pullRequest: (
    <>
      <circle cx="7" cy="6" r="2" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="17" cy="18" r="2" />
      <path d="M7 8v8M17 16V9.5A3.5 3.5 0 0 0 13.5 6H12m2-2.5L11.5 6 14 8.5" />
    </>
  ),
  memory: (
    <>
      <path d="M12 5.2a2.9 2.9 0 1 0-5.8.1 3.9 3.9 0 0 0-2.4 5.6 3.9 3.9 0 0 0 .5 6.4A3.9 3.9 0 1 0 12 18z" />
      <path d="M12 5.2a2.9 2.9 0 1 1 5.8.1 3.9 3.9 0 0 1 2.4 5.6 3.9 3.9 0 0 1-.5 6.4A3.9 3.9 0 1 1 12 18z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
    </>
  ),
  devices: (
    <>
      <rect x="3" y="5" width="13" height="9.5" rx="1.6" />
      <path d="M1.8 17.5h13" />
      <rect x="17.5" y="8" width="4.5" height="10" rx="1.3" />
    </>
  ),
  browser: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M4 12h16M12 4c2.3 2.2 3.4 4.9 3.4 8s-1.1 5.8-3.4 8c-2.3-2.2-3.4-4.9-3.4-8S9.7 6.2 12 4z" />
    </>
  ),
  computer: (
    <>
      <rect x="3.5" y="4.5" width="17" height="11.5" rx="2" />
      <path d="M9 19.5h6M12 16v3.5" />
    </>
  ),
  handoff: (
    <path d="M4.5 11.5V10a4 4 0 0 1 4-4h11m-3-3 3 3-3 3M19.5 12.5V14a4 4 0 0 1-4 4h-11m3 3-3-3 3-3" />
  ),
  schedule: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  preview: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
      <path d="M3.5 9h17M6.5 7h.01M9 7h.01" />
    </>
  ),
  terminal: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
      <path d="m7.5 10 2.6 2.2-2.6 2.2M12.5 15h4" />
    </>
  ),
  branch: (
    <>
      <circle cx="7" cy="6" r="2" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="17" cy="8" r="2" />
      <path d="M7 8v8M17 10c0 4-4 3.5-8.6 6.6" />
    </>
  ),
  issue: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  team: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3.5 19c.6-3.2 2.7-5 5.5-5s4.9 1.8 5.5 5M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14.4c1.6.7 2.6 2.3 3 4.6" />
    </>
  ),
  voice: (
    <>
      <rect x="9" y="3.5" width="6" height="10.5" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.8" />
    </>
  ),
  simulator: (
    <>
      <rect x="6.5" y="3" width="11" height="18" rx="2.6" />
      <path d="M10.5 18h3M10 9.5l3.6 2.2-3.6 2.2z" />
    </>
  ),
  tools: <path d="M9 3.8v4.4M15 3.8v4.4M6.4 8.2h11.2V12a5.6 5.6 0 0 1-11.2 0zM12 17.6v2.8" />,
  secrets: (
    <>
      <circle cx="8" cy="12" r="3.6" />
      <path d="M11.6 12h8.9M17.5 12v3M20.5 12v2.4" />
    </>
  ),
  workflow: (
    <>
      <rect x="3.5" y="4" width="6.5" height="5.5" rx="1.4" />
      <rect x="14" y="14.5" width="6.5" height="5.5" rx="1.4" />
      <path d="M6.8 9.5v4.2a3.5 3.5 0 0 0 3.5 3.5H14" />
    </>
  ),
  link: (
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  ),
  bell: <path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4" />,
  shield: <path d="M12 3.2 19 6v5.2c0 4.4-3 8.3-7 9.6-4-1.3-7-5.2-7-9.6V6zM9 12l2.2 2.2L15.2 10" />,
  key: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.2" />
      <path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.8" />
      <path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" />
    </>
  ),
  doc: (
    <>
      <path d="M6.5 3.5h7l4 4v13h-11z" />
      <path d="M13.5 3.5v4h4M9 12.5h6M9 16h6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  bookmark: <path d="M7 3.8h10v16.4l-5-3.6-5 3.6z" />,
} satisfies Record<string, ReactNode>;

export type LineIconName = keyof typeof PATHS;

/** A line glyph on a mist tile. It eases to iris when it, or the link around it, is hovered. */
export function LineIcon({ name, className }: { name: LineIconName; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx(
        "icon-tile icon-tile-soft inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-mist text-ink [&>svg]:size-5",
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {PATHS[name]}
      </svg>
    </span>
  );
}
