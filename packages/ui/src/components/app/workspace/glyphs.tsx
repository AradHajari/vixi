// Workspace glyphs: 24-unit line icons, 1.7 stroke, matching components/app/icons.tsx. Covers every ToolIcon key.
import type { ToolIcon } from "@hermes/client";
import type { SVGProps } from "react";
import { iconStroke } from "../../../lib/icon-stroke";

const P: Record<string, React.ReactNode> = {
  /* tool icons */
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5M12 3.5C9.6 5.9 8.5 8.8 8.5 12s1.1 6.1 3.5 8.5" /></>,
  cursor: <path d="M6 4l12.5 7.2-5.6 1.3-2.6 5.5z" />,
  keyboard: <><rect x="3" y="6.5" width="18" height="11" rx="2.2" /><path d="M7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M8 14h8" /></>,
  scroll: <><rect x="7" y="3.5" width="10" height="17" rx="5" /><path d="M12 7.5v3" /></>,
  camera: <><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="12.8" r="3.2" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17" /></>,
  code: <path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.4 5l-2.8 14" />,
  file: <><path d="M6.5 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z" /><path d="M13.5 3.5V8H18" /></>,
  "file-edit": <><path d="M13 20.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5h7L18 8v3" /><path d="M13.5 3.5V8H18M14.5 20.5v-2.2l4.6-4.6 2.2 2.2-4.6 4.6z" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  brain: <><path d="M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.5 5.3A3 3 0 0 0 7 17.5a2.5 2.5 0 0 0 5 .5V6a1.8 1.8 0 0 0-3-1.5zM15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.5 5.3 3 3 0 0 1-2.5 4.7 2.5 2.5 0 0 1-5 .5" /></>,
  send: <path d="M20.5 3.5L10 14M20.5 3.5l-6.5 17-4-6.5-6.5-4z" />,
  mail: <><rect x="3" y="5.5" width="18" height="13" rx="2.2" /><path d="M3.5 7l8.5 6 8.5-6" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  card: <><rect x="3" y="5.5" width="18" height="13" rx="2.2" /><path d="M3 10h18M7 15h3" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="M4 17.5l4.5-4.5 3.5 3.5 2.5-2.5 5.5 5" /></>,
  laptop: <><rect x="4.5" y="5" width="15" height="10.5" rx="1.6" /><path d="M2.5 19h19" /></>,
  list: <path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />,
  sparkle: <path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8zM18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l3 3" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  home: <path d="M4 11l8-6.5 8 6.5M6 9.5V19a1 1 0 0 0 1 1h3.5v-5h3v5H17a1 1 0 0 0 1-1V9.5" />,
  music: <><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></>,
  github: <path d="M9 19c-4 1.3-4-2-6-2.5M15 21v-3.5a3 3 0 0 0-.9-2.3c2.9-.3 6-1.4 6-6.4a5 5 0 0 0-1.4-3.5 4.6 4.6 0 0 0-.1-3.5s-1.1-.3-3.6 1.4a12.4 12.4 0 0 0-6.5 0C6 1.5 4.9 1.8 4.9 1.8a4.6 4.6 0 0 0-.1 3.5A5 5 0 0 0 3.4 8.8c0 5 3.1 6.1 6 6.4a3 3 0 0 0-.9 2.3V21" />,
  tabs: <><rect x="3.5" y="7" width="17" height="12.5" rx="2" /><path d="M3.5 7V6a1.5 1.5 0 0 1 1.5-1.5h5L11.5 7" /></>,
  download: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />,
  wrench: <path d="M14.5 6.5a4 4 0 0 0 5 5L13 18a2.1 2.1 0 0 1-3-3l6.5-6.5zM14.5 6.5a4 4 0 0 1 4.6-2.8l-2.6 2.6.4 2.2 2.2.4 2.6-2.6a4 4 0 0 1-2.8 4.6M10 15l-5.5 5.5" />,
  chat: <path d="M4.5 6A2.5 2.5 0 0 1 7 3.5h10A2.5 2.5 0 0 1 19.5 6v7.5A2.5 2.5 0 0 1 17 16h-6.5l-4.5 4v-4H7a2.5 2.5 0 0 1-2.5-2.5z" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  undo: <path d="M8.5 5L4 9.5 8.5 14M4.5 9.5H15a5 5 0 0 1 0 10h-3" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,

  /* workspace ui */
  "panel-right": <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>,
  activity: <path d="M3.5 12h3.5l2.5-6 5 12 2.5-6h3.5" />,
  notes: <><path d="M6.5 3.5h11A1.5 1.5 0 0 1 19 5v14a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z" /><path d="M8.5 8h7M8.5 12h7M8.5 16h4" /></>,
  folder: <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.5l2 2.2H19A1.5 1.5 0 0 1 20.5 9.2V17.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />,
  web: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M3 9h18M6 6.8h.01M8.5 6.8h.01" /></>,
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  pin: <path d="M9.5 3.5h5l-.8 5.5 3.3 3v1.5H7V12l3.3-3zM12 13.5v7" />,
  back: <path d="M14.5 6l-6 6 6 6" />,
  forward: <path d="M9.5 6l6 6-6 6" />,
  reload: <path d="M19 12a7 7 0 1 1-2.1-5M19 4.5V8h-3.5" />,
  lock: <><rect x="5.5" y="10.5" width="13" height="9.5" rx="2.2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />,
  pause: <><rect x="7" y="5.5" width="3.5" height="13" rx="1" fill="currentColor" stroke="none" /><rect x="13.5" y="5.5" width="3.5" height="13" rx="1" fill="currentColor" stroke="none" /></>,
  "step-back": <><path d="M17.5 6v12L9 12z" fill="currentColor" stroke="none" /><path d="M6.5 6v12" /></>,
  "step-fwd": <><path d="M6.5 6v12L15 12z" fill="currentColor" stroke="none" /><path d="M17.5 6v12" /></>,
  replay: <path d="M5 12a7 7 0 1 0 2.1-5M5 4.5V8h3.5" />,
  chevron: <path d="M9.5 6l6 6-6 6" />,
  "chevron-down": <path d="M6 9.5l6 6 6-6" />,
  external: <path d="M14 4.5h5.5V10M19.5 4.5l-8.5 8.5M17.5 14v4.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 6 7h4.5" />,
  copy: <><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" /><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.6" /><rect x="13" y="4" width="7" height="7" rx="1.6" /><rect x="4" y="13" width="7" height="7" rx="1.6" /><rect x="13" y="13" width="7" height="7" rx="1.6" /></>,
  rows: <path d="M4 6.5h16M4 12h16M4 17.5h16" />,
  arrow: <path d="M12 5v14M6.5 13.5L12 19l5.5-5.5" />,
  follow: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3" /></>,
  more: <><circle cx="6" cy="12" r="1.3" fill="currentColor" /><circle cx="12" cy="12" r="1.3" fill="currentColor" /><circle cx="18" cy="12" r="1.3" fill="currentColor" /></>,
  upload: <path d="M12 19V8M7.5 12.5L12 8l4.5 4.5M5 4.5h14" />,
  alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 8v4.5M12 15.8h.01" /></>,
};

export type GlyphName = ToolIcon | keyof typeof P;

export function Glyph({ name, size = 16, className, strokeWidth, ...rest }: { name: GlyphName | string; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? iconStroke(className, size)}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false" className={className} {...rest}>
      {P[name] ?? P.wrench}
    </svg>
  );
}

/** Small spinner that matches the glyph size. */
export function Spin({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <span className={`ws-spin ${className ?? ""}`} aria-hidden>
      <svg viewBox="0 0 24 24" width={size} height={size}>
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".18" strokeWidth="2.6" />
        <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(" ");
