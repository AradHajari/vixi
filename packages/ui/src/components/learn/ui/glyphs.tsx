import type { SVGProps } from "react";
import { Icon } from "../../app/icons";
import { iconStroke } from "../../../lib/icon-stroke";

// Line glyphs for the study tools (24px grid, 1.8 stroke, round caps), matching components/app/icons.tsx.
const G: Record<string, React.ReactNode> = {
  notes: <><path d="M6 3.5h9l3.5 3.5v13.5H6z" /><path d="M14.5 3.5V7.5h4M9 12h6M9 15.5h6M9 8.5h3" /></>,
  cards: <><rect x="3" y="7" width="14" height="12" rx="2" /><path d="M7 4h12a2 2 0 0 1 2 2v9" /><path d="M7 13h6" /></>,
  quiz: <><circle cx="12" cy="12" r="8.5" /><path d="M9.6 9.6a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6M12 16.8h.01" /></>,
  test: <><rect x="5" y="3.5" width="14" height="17" rx="2" /><path d="M9 3.5V5h6V3.5M8.5 10l1.5 1.5 3-3M8.5 15.5h7" /></>,
  plan: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 9.5h17M8 3v4M16 3v4M8 13.5h3M8 16.5h6" /></>,
  tutor: <><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4h0A2.5 2.5 0 0 1 4 13.5z" /><path d="M9 9.5h.01M12 9.5h.01M15 9.5h.01" /></>,
  grade: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4M15 20h5" /></>,
  camera: <><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="13" r="3.5" /></>,
  flame: <path d="M12 21c-3.6 0-6.5-2.6-6.5-6.2 0-3.3 2.4-5.2 3.6-7.8.4 1.7 1.4 2.8 2.4 3.3.2-2.6 1.3-5 3.5-6.8-.2 2.8.9 4.6 2.2 6.3 1 1.3 1.3 2.6 1.3 4.6C18.5 18.1 15.6 21 12 21z" />,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  book: <><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z" /><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z" /></>,
  sparkle: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />,
  back: <path d="M15 5l-7 7 7 7" />,
  next: <path d="M9 5l7 7-7 7" />,
  shuffle: <path d="M3 7h3.5c2.5 0 3.7 1.4 5 4l1 2c1.3 2.6 2.5 4 5 4H21M18 4l3 3-3 3M3 17h3.5c1.2 0 2.1-.3 2.8-1M14.7 8c.7-.7 1.6-1 2.8-1H21M18 14l3 3-3 3" />,
  flag: <path d="M5.5 21V4.5M5.5 4.5h11l-2 4 2 4h-11" />,
  timer: <><circle cx="12" cy="13" r="7.5" /><path d="M12 9v4l2.5 1.5M9.5 2.5h5" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  upload: <path d="M12 16V5M7 9.5l5-5 5 5M5 20h14" />,
  link: <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />,
  type: <path d="M5 7V5h14v2M12 5v14M9 19h6" />,
  youtube: <><rect x="3" y="6" width="18" height="12" rx="3.5" /><path d="M10.5 9.5v5l4-2.5z" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  retry: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />,
  printer: <><path d="M7 9V4h10v5M7 17H5a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 5 9h14a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 19 17h-2" /><path d="M7 14h10v6H7z" /></>,
  download: <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />,
  more: <><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>,
  trash: <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  grip: <><circle cx="9" cy="6" r="1.2" fill="currentColor" /><circle cx="15" cy="6" r="1.2" fill="currentColor" /><circle cx="9" cy="12" r="1.2" fill="currentColor" /><circle cx="15" cy="12" r="1.2" fill="currentColor" /><circle cx="9" cy="18" r="1.2" fill="currentColor" /><circle cx="15" cy="18" r="1.2" fill="currentColor" /></>,
  up: <path d="M6 15l6-6 6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  target: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /></>,
  trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4.5v1.5A3.5 3.5 0 0 0 8 11M16 6h3.5v1.5A3.5 3.5 0 0 1 16 11M12 13v4M8.5 20h7M10 17h4v3h-4z" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  quote: <path d="M7 7h4v5c0 2.5-1.3 4-4 5M14 7h4v5c0 2.5-1.3 4-4 5" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  collapse: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" /></>,
  minus: <path d="M5 12h14" />,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18h2" /></>,
  wand: <path d="M4 20L15 9M14 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM19 11l.6 1.4L21 13l-1.4.6L19 15l-.6-1.4L17 13l1.4-.6z" />,
  // Classes, assignments and grading (teacher + student).
  school: <path d="M3 9l9-5 9 5-9 5zM7 11.2V16c0 1.5 2.2 3 5 3s5-1.5 5-3v-4.8M21 9v6" />,
  users: <><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6M16 5.2a3 3 0 0 1 0 5.6M17.5 14.6c1.7.6 2.7 2 3 4.4" /></>,
  chart: <path d="M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3" />,
  grid: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  rows: <path d="M4 6h16M4 12h16M4 18h10" />,
  keyboard: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></>,
  inbox: <path d="M3 13l2.5-7.5A1.5 1.5 0 0 1 6.9 4.5h10.2a1.5 1.5 0 0 1 1.4 1L21 13v5.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5zM3 13h5l1.5 2.5h5L16 13h5" />,
  pin: <><path d="M12 21s-6-5.4-6-10.5A6 6 0 0 1 18 10.5C18 15.6 12 21 12 21z" /><circle cx="12" cy="10.5" r="2" /></>,
  doc: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  sliders: <path d="M4 7h10M18 7h2M4 17h4M12 17h8M14 4.5v5M8 14.5v5" />,
};

// Names the app's <Icon> draws (components/app/icons.tsx falls back to "plug" for anything else, so only these defer to it).
const APP_ICONS = new Set(["chat", "plug", "devices", "settings", "send", "stop", "menu", "key", "card", "logout", "laptop", "globe", "terminal",
  "external", "sidebar", "shield", "bank", "receipt", "plane", "store", "paperclip", "file", "file-text", "image", "music", "film", "archive",
  "cube", "table", "slides", "code", "font", "learn"]);

/** Learn line glyph; names it lacks fall back to the app Icon when that knows them, else the sparkle. */
export function LearnGlyph({ name, className = "size-5", ...rest }: { name: string } & SVGProps<SVGSVGElement>) {
  if (!G[name] && APP_ICONS.has(name)) return <Icon name={name} className={className} {...rest} />;
  // Direction glyphs mirror in right-to-left layouts.
  const cls = name === "back" || name === "next" ? `${className} rtl:-scale-x-100` : className;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={iconStroke(className)} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cls} {...rest}>
      {G[name] ?? G.sparkle}
    </svg>
  );
}
