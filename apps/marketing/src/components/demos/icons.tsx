import type { CSSProperties, ReactNode } from "react";

import { type AppId, GLYPHS } from "../marketing/app-glyph";

/** Line glyphs on a 24px grid. */
const PATHS = {
  check: "M5 12.5l4.2 4.2L19 7",
  x: "M6 6l12 12M18 6L6 18",
  calendar: "M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5",
  branch:
    "M7 4v11M7 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17 9c0 4-10 2.5-10 6",
  terminal: "M4 5h16v14H4zM7.5 10l3 2.5-3 2.5M12.5 15.5H16",
  phone:
    "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM10.5 18h3",
  laptop: "M5 6h14v9.5H5zM3 18.5h18",
  lock: "M6.5 10.5h11V20h-11zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5",
  mic: "M12 3.5a2.8 2.8 0 0 1 2.8 2.8v5.4a2.8 2.8 0 0 1-5.6 0V6.3A2.8 2.8 0 0 1 12 3.5zM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5",
  send: "M12 19V5M6 11l6-6 6 6",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20",
  file: "M6.5 3.5h7l4 4V20.5h-11zM13.5 3.5v4h4M9 12.5h6M9 16h6",
  bolt: "M13 3L5.5 13.5H12L11 21l7.5-10.5H12z",
  tag: "M3.5 12V4.5H11l9 9-7.5 7.5zM7.5 8.5h.01",
  user: "M12 4a3.8 3.8 0 1 0 0 7.6A3.8 3.8 0 0 0 12 4zM5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  bell: "M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4",
  play: "M8 5.5v13l10.5-6.5z",
  pause: "M8 5.5v13M16 5.5v13",
  pen: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3",
  bookmark: "M7 3.5h10v17l-5-3.6-5 3.6z",
  issue:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  pr: "M7 4v16M7 4a2.2 2.2 0 1 0 0 .01M17 20a2.2 2.2 0 1 0 0-.01M17 17.8V9a3 3 0 0 0-3-3h-3M13 3.5L10.5 6 13 8.5",
  chevron: "M9 6l6 6-6 6",
  swap: "M4.5 11.5V10a4 4 0 0 1 4-4h11m-3-3l3 3-3 3M19.5 12.5V14a4 4 0 0 1-4 4h-11m3 3l-3-3 3-3",
  heart:
    "M12 19.5s-7.5-4.4-7.5-9.7A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8c0 5.3-7.5 9.7-7.5 9.7z",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  trash: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13",
  globe:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5S9.5 6.1 12 3.5z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  bubble: "M5 18.5l1.2-3.4A7.5 7.5 0 1 1 9 18.1z",
  bulb: "M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 3.5z",
} as const;

export type IconName = keyof typeof PATHS;

export function Ico({
  name,
  size = 16,
  stroke = 1.8,
  className,
}: {
  name: IconName;
  size?: number;
  stroke?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

const LINE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const EXTRA = {
  memory: <path {...LINE} d={PATHS.bookmark} />,
  swap: <path {...LINE} d={PATHS.swap} />,
  sheet: <path {...LINE} d="M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14" />,
} satisfies Record<string, ReactNode>;

export type DemoApp = AppId | keyof typeof EXTRA;

/** The app's glyph in the surrounding text colour on a faint tint of it, so it reads on every surface. */
export function AppTile({
  app,
  size = 32,
  className,
  style,
}: {
  app: DemoApp;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const glyphs: Record<DemoApp, ReactNode> = { ...GLYPHS, ...EXTRA };
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center ${className ?? ""}`}
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.28,
        background: "color-mix(in oklab, currentColor 7%, transparent)",
        boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 13%, transparent)",
        ...style,
      }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} focusable="false">
        {glyphs[app]}
      </svg>
    </span>
  );
}
