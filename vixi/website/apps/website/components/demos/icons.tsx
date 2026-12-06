import type { Translator } from "@vixi/ui/lib/i18n/format";
import type { CSSProperties } from "react";

/** Original line glyphs (24px grid, 1.8 stroke). No third-party marks. */
const P: Record<string, string> = {
  check: "M5 12.5l4.2 4.2L19 7",
  x: "M6 6l12 12M18 6L6 18",
  mail: "M3.5 6.5h17v11h-17zM4 7l8 6 8-6",
  calendar: "M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5",
  hash: "M9.5 4L8 20M16 4l-1.5 16M4.5 9h15M4 15h15",
  branch: "M7 4v11M7 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17 9c0 4-10 2.5-10 6",
  bubble: "M5 18.5l1.2-3.4A7.5 7.5 0 1 1 9 18.1z",
  drive: "M8.5 4h7l5 8.5-3.5 6h-10L3.5 12.5zM8.5 4l5 8.5h7M7 18.5l5-8",
  waves: "M5.5 9.5c4-1.5 9-1 13 1M6.5 13c3.5-1.2 7.5-.8 10.5.8M7.5 16.3c2.7-.8 5.5-.6 8 .6",
  sparkle: "M12 3.5l1.9 6.1 6.1 1.9-6.1 1.9L12 19.5l-1.9-6.1-6.1-1.9 6.1-1.9z",
  hex: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM9.5 10l-2 2 2 2M14.5 10l2 2-2 2",
  terminal: "M4 5h16v14H4zM7.5 10l3 2.5-3 2.5M12.5 15.5H16",
  globe: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5S9.5 6.1 12 3.5z",
  phone: "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM10.5 18h3",
  laptop: "M5 6h14v9.5H5zM3 18.5h18",
  watch: "M8 7h8v10H8zM9.5 7l.7-3h3.6l.7 3M9.5 17l.7 3h3.6l.7-3",
  plane: "M10.5 13.5L3.5 11l1.4-1.4 7.1.9 4.6-4.6a1.8 1.8 0 0 1 2.5 2.5l-4.6 4.6.9 7.1-1.4 1.4-2.5-7-3 3v2.5L7.3 21l-1.1-3.2L3 16.7l1-1.2h2.5z",
  card: "M3.5 6h17v12h-17zM3.5 10h17M7 14.5h3.5",
  shield: "M12 3.5l7 2.6v5.4c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6.1zM8.8 12l2.3 2.3 4.2-4.3",
  lock: "M6.5 10.5h11V20h-11zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5",
  mic: "M12 3.5a2.8 2.8 0 0 1 2.8 2.8v5.4a2.8 2.8 0 0 1-5.6 0V6.3A2.8 2.8 0 0 1 12 3.5zM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5",
  send: "M12 19V5M6 11l6-6 6 6",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20",
  file: "M6.5 3.5h7l4 4V20.5h-11zM13.5 3.5v4h4M9 12.5h6M9 16h6",
  bolt: "M13 3L5.5 13.5H12L11 21l7.5-10.5H12z",
  cart: "M3.5 4.5h2.2l2 10.5h10l1.8-7.5H7M9.5 19.5h.01M16.5 19.5h.01",
  tag: "M3.5 12V4.5H11l9 9-7.5 7.5zM7.5 8.5h.01",
  user: "M12 4a3.8 3.8 0 1 0 0 7.6A3.8 3.8 0 0 0 12 4zM5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  bell: "M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4",
  play: "M8 5.5v13l10.5-6.5z",
  pause: "M8 5.5v13M16 5.5v13",
  archive: "M3.5 5h17v4h-17zM5 9v10.5h14V9M10 13h4",
  pen: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3",
  bookmark: "M7 3.5h10v17l-5-3.6-5 3.6z",
  brain: "M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.5 5.3A3 3 0 0 0 7 17.5a2.8 2.8 0 0 0 5 1.2V5.7A3 3 0 0 0 9 4.5zM15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.5 5.3 3 3 0 0 1-2.5 4.7 2.8 2.8 0 0 1-5 1.2",
  rain: "M7 15.5a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 8.3 3.6 3.6 0 0 1 17 15.5zM8.5 18.5l-1 2M12.5 18.5l-1 2M16.5 18.5l-1 2",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  bulb: "M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 3.5z",
  refund: "M4.5 9.5h11a4.5 4.5 0 0 1 0 9H9M8 6L4.5 9.5 8 13",
  receipt: "M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8.5h6M9 12h6M9 15.5h3.5",
  store: "M4 9.5L5.5 4.5h13L20 9.5M4 9.5h16v0a2.7 2.7 0 0 1-5.3 0 2.7 2.7 0 0 1-5.4 0A2.7 2.7 0 0 1 4 9.5zM5.5 12v8h13v-8M10 20v-4.5h4V20",
  face: "M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M9 9.5v1.2M15 9.5v1.2M12 9.5v3.5h-1M9.5 15.5c1.4 1.2 3.6 1.2 5 0",
  folder: "M3.5 6.5h6l2 2h9v11h-17z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  issue: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  pr: "M7 4v16M7 4a2.2 2.2 0 1 0 0 .01M17 20a2.2 2.2 0 1 0 0-.01M17 17.8V9a3 3 0 0 0-3-3h-3M13 3.5L10.5 6 13 8.5",
  seat: "M7 4.5v8.5a2 2 0 0 0 2 2h7M7 19.5h10M16 15l1 4.5",
  chevron: "M9 6l6 6-6 6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  plus: "M12 5v14M5 12h14",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  box: "M12 3.5l8 4v9l-8 4-8-4v-9zM4 7.5l8 4 8-4M12 11.5v9",
  heart: "M12 19.5s-7.5-4.4-7.5-9.7A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8c0 5.3-7.5 9.7-7.5 9.7z",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  trash: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13",
  food: "M5 11.5h14a7 7 0 0 1-14 0zM8 8.5c0-1.5 1-1.5 1-3M12 8.5c0-1.5 1-1.5 1-3M16 8.5c0-1.5 1-1.5 1-3",
  doc: "M6.5 3.5h11v17h-11zM9 8h6M9 11.5h6M9 15h4",
  pin: "M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21zM12 8.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  wifi: "M3.5 9a12 12 0 0 1 17 0M6.5 12.3a7.5 7.5 0 0 1 11 0M9.5 15.5a3.3 3.3 0 0 1 5 0M12 19h.01",
};

export type IconName = keyof typeof P | string;

export function Ico({ name, size = 16, className, style, stroke = 1.8 }: { name: IconName; size?: number; className?: string; style?: CSSProperties; stroke?: number }) {
  const fill = name === "play" || name === "sparkle" ? "currentColor" : "none";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden>
      <path d={P[name] ?? P.dots} />
    </svg>
  );
}

/* ---------- app tiles (rounded squares, original glyphs) ---------- */

export type AppKey =
  | "gmail" | "calendar" | "slack" | "github" | "whatsapp" | "drive" | "spotify" | "claude" | "codex" | "terminal" | "browser" | "phone"
  | "ideas" | "flights" | "card" | "memory" | "store" | "food" | "files" | "sign" | "mac";

const APPS: Record<AppKey, { icon: string; bg: string; fg?: string }> = {
  gmail: { icon: "mail", bg: "linear-gradient(140deg,#ff9f8a,#ff6f7d)" },
  calendar: { icon: "calendar", bg: "linear-gradient(140deg,#7fd3ff,#4a9dff)" },
  slack: { icon: "hash", bg: "linear-gradient(140deg,#b39cff,#7a5cf0)" },
  github: { icon: "branch", bg: "linear-gradient(140deg,#3a3a46,#16161d)" },
  whatsapp: { icon: "bubble", bg: "linear-gradient(140deg,#7ff0bf,#2fc489)" },
  drive: { icon: "drive", bg: "linear-gradient(140deg,#ffd27a,#ffaa4d)" },
  spotify: { icon: "waves", bg: "linear-gradient(140deg,#6fe7a8,#1fae6a)" },
  claude: { icon: "sparkle", bg: "linear-gradient(140deg,#ffbf98,#f08a5d)" },
  codex: { icon: "hex", bg: "linear-gradient(140deg,#5a5a6a,#24242e)" },
  terminal: { icon: "terminal", bg: "linear-gradient(140deg,#2c2c36,#0e0e13)" },
  browser: { icon: "globe", bg: "linear-gradient(140deg,#8ee0ff,#5b8cff)" },
  phone: { icon: "phone", bg: "linear-gradient(140deg,#a99bff,#6d5df5)" },
  ideas: { icon: "bulb", bg: "linear-gradient(140deg,#ffe08a,#ffb547)" },
  flights: { icon: "plane", bg: "linear-gradient(140deg,#8fd8ff,#5b7cff)" },
  card: { icon: "card", bg: "linear-gradient(140deg,#ffb7d0,#ff7aa8)" },
  memory: { icon: "bookmark", bg: "linear-gradient(140deg,#c4b8ff,#8b7cff)" },
  store: { icon: "store", bg: "linear-gradient(140deg,#9be8c8,#45c9a0)" },
  food: { icon: "food", bg: "linear-gradient(140deg,#ffcf9a,#ff9a62)" },
  files: { icon: "folder", bg: "linear-gradient(140deg,#9fd0ff,#5aa2f2)" },
  sign: { icon: "pen", bg: "linear-gradient(140deg,#c0b3ff,#7f6cf2)" },
  mac: { icon: "laptop", bg: "linear-gradient(140deg,#d4d4dc,#9a9aa6)" },
};

/** The app's display name (messages: demos.ui.apps.<key>; brand names stay as they are). `t`: a root translator. */
export function appName(k: AppKey, t: Translator) { return t(`demos.ui.apps.${k}`); }

/**
 * An app tile. "mono" (default) is the calm, site-wide treatment: the glyph in the surrounding text colour on a
 * faint tint of it, with a hairline, so it reads on paper, mist and the dark terminal alike. "color" is reserved
 * for the hero orbit (the page's one "wow"), slightly desaturated.
 */
export function AppTile({ app, size = 32, className, style, tone = "mono" }: { app: AppKey; size?: number; className?: string; style?: CSSProperties; tone?: "mono" | "color" }) {
  const a = APPS[app];
  const mono = tone === "mono";
  return (
    <span
      aria-hidden
      className={"inline-flex shrink-0 items-center justify-center " + (mono ? "" : "text-white ") + (className ?? "")}
      style={{
        width: size, height: size, borderRadius: size * 0.28,
        ...(mono
          ? { background: "color-mix(in oklab, currentColor 7%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 13%, transparent)" }
          : { background: a.bg, boxShadow: "inset 0 1px 0 rgba(255,255,255,.35), 0 1px 2px rgba(0,0,0,.12)", filter: "saturate(.82)" }),
        ...style,
      }}
    >
      <Ico name={a.icon} size={Math.round(size * (mono ? 0.54 : 0.56))} stroke={mono ? 1.8 : 2} />
    </span>
  );
}
