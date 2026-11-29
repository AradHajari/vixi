// Glyphs for every ToolIcon key (packages/client/src/activity.ts). 24px viewBox, 1.6px stroke, round caps, like
// components/app/icons.tsx. Shared by the thread, the workspace panels and the composer.
import type { SVGProps } from "react";
import type { ToolIcon } from "@hermes/client";
import { iconStroke } from "../../../lib/icon-stroke";

const G: Record<ToolIcon, React.ReactNode> = {
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z" /></>,
  cursor: <path d="M6 4.5l12.5 5.2-5.3 1.9-1.9 5.3z M13.2 11.6l4.8 4.8" />,
  keyboard: <><rect x="3" y="6.5" width="18" height="11" rx="2.2" /><path d="M7 10.2h.01M10.3 10.2h.01M13.7 10.2h.01M17 10.2h.01M8 14h8" /></>,
  scroll: <><rect x="7.5" y="3.5" width="9" height="17" rx="4.5" /><path d="M12 7.5v3" /><path d="M10 15.5l2 2 2-2" /></>,
  camera: <><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="12.8" r="3.3" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M7 9.5l2.8 2.5L7 14.5M12.5 14.5h4.5" /></>,
  code: <path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.3 5.5l-2.6 13" />,
  file: <><path d="M6.5 3.5h7l4 4v12a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" /><path d="M13.5 3.5v4h4M8.5 12.5h7M8.5 16h5" /></>,
  "file-edit": <><path d="M12 20.5H6.5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1h7l4 4v3.5" /><path d="M13.5 3.5v4h4" /><path d="M14.5 20.5v-2.2l4.6-4.6a1.5 1.5 0 0 1 2.1 2.1l-4.6 4.7z" /></>,
  search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="M15.5 15.5l4.5 4.5" /></>,
  brain: <><path d="M11.5 5.5A2.75 2.75 0 0 0 6.6 6.9 2.9 2.9 0 0 0 4.8 11.6a2.9 2.9 0 0 0 1.4 4.6 2.8 2.8 0 0 0 5.3 1.3z" /><path d="M12.5 5.5a2.75 2.75 0 0 1 4.9 1.4 2.9 2.9 0 0 1 1.8 4.7 2.9 2.9 0 0 1-1.4 4.6 2.8 2.8 0 0 1-5.3 1.3z" /><path d="M8.5 10.5c1 0 1.8.6 1.8 1.6M15.5 10.5c-1 0-1.8.6-1.8 1.6" /></>,
  send: <path d="M20 4L3.8 10.6l6.6 2.9 2.9 6.6zM20 4l-9.6 9.5" />,
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.2" /><path d="M4 7l8 6 8-6" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  card: <><rect x="3" y="5.5" width="18" height="13" rx="2.2" /><path d="M3 10h18M7 15h3" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.2" /><circle cx="9" cy="9.5" r="1.6" /><path d="M20.5 15.5l-4.5-4.5-8.5 8.5" /></>,
  laptop: <><rect x="4.5" y="5" width="15" height="10.5" rx="1.5" /><path d="M2.5 19h19" /></>,
  list: <path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />,
  sparkle: <path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1L5 10.5l5.1-1.9zM18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2.5 2.5" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  home: <path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6h-6v6H5.5A1.5 1.5 0 0 1 4 19z" />,
  music: <><path d="M9 17.5V5.5l10-2v12" /><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="16.5" cy="15.5" r="2.5" /></>,
  github: <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />,
  tabs: <><rect x="3.5" y="6.5" width="17" height="13" rx="2" /><path d="M3.5 10.5h17M7.5 6.5V4.5h5v2" /></>,
  download: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />,
  wrench: <path d="M14.7 6.3a4 4 0 0 0-5.3 5.3L4 17l3 3 5.4-5.4a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.6-.4-.4-2.6z" />,
  chat: <path d="M4.5 6A2.5 2.5 0 0 1 7 3.5h10A2.5 2.5 0 0 1 19.5 6v7.5A2.5 2.5 0 0 1 17 16h-6.5l-4.5 4v-4H7a2.5 2.5 0 0 1-2.5-2.5z" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  undo: <path d="M8 6.5L4 10.5l4 4M4.5 10.5H15a5 5 0 0 1 0 10h-3" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
};

/** One tool glyph. `name` falls back to the wrench for unknown keys. */
export function ToolGlyph({ name, className = "size-4", strokeWidth, ...rest }: { name: ToolIcon | string } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? iconStroke(className)} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      {G[name as ToolIcon] ?? G.wrench}
    </svg>
  );
}

/** Small UI glyphs used by the chat (chevrons, copy, pin…), same stroke system. */
const U = {
  chevron: <path d="M9 6l6 6-6 6" />,
  "chevron-down": <path d="M6 9l6 6 6-6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2.2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
  pin: <path d="M9.5 4h5l-.8 5.2 3.3 3.3H7l3.3-3.3zM12 12.5V20" />,
  retry: <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9M4.5 4.5V9H9" />,
  external: <path d="M14 4.5h5.5V10M19.5 4.5l-8.5 8.5M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" />,
  arrow: <path d="M12 5v14M6 13l6 6 6-6" />,
  lock: <><rect x="5.5" y="10.5" width="13" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  shield: <path d="M12 3.5l7 2.8v5.2c0 4.2-2.9 7.9-7 9-4.1-1.1-7-4.8-7-9V6.3z" />,
  search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="M15.5 15.5l4.5 4.5" /></>,
  compose: <><path d="M12 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V12" /><path d="M17.8 3.9a1.9 1.9 0 0 1 2.7 2.7L13 14l-3.5.9.9-3.5z" /></>,
  sidebar: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>,
  /** A window (title bar line): "open in its own window". */
  window: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 9.5h17" /></>,
  more: <><circle cx="6" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="18" cy="12" r="1.2" fill="currentColor" /></>,
  edit: <path d="M4.5 19.5h3.8L19 8.8a2 2 0 0 0 0-2.8l-1-1a2 2 0 0 0-2.8 0L4.5 15.7zM14 6.5l3.5 3.5" />,
  branch: <><circle cx="7" cy="5.5" r="2" /><circle cx="7" cy="18.5" r="2" /><circle cx="17" cy="8.5" r="2" /><path d="M7 7.5v9M17 10.5c0 4-4 4-8.6 6.6" /></>,
  trash: <path d="M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6.5 7l.9 12a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12" />,
  alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.8v4.7M12 16h.01" /></>,
  bell: <><path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></>,
  plane: <path d="M10.5 13.5L3 11l1.5-1.5 7.5.5 4.5-4.5a2.1 2.1 0 0 1 3 3L15 13l.5 7.5L14 22l-2.5-7.5M7 17l-3 1 1-3" />,
  inbox: <><path d="M3.5 13.5l2.6-7.2A2 2 0 0 1 8 5h8a2 2 0 0 1 1.9 1.3l2.6 7.2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5" /></>,
  cloud: <path d="M7.5 18.5a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17.6 9.6a4.5 4.5 0 0 1-.6 8.9z" />,
  /** Lines pressed together toward the middle: a conversation compacted into a summary. */
  compact: <path d="M5 4.5h14M5 19.5h14M12 6.5v4M9.5 8.5L12 11l2.5-2.5M12 17.5v-4M9.5 15.5L12 13l2.5 2.5" />,
  laptop: <><rect x="4.5" y="5" width="15" height="10.5" rx="1.5" /><path d="M2.5 19h19" /></>,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 17.5h2" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z" /></>,
} as const;
export type UiGlyphName = keyof typeof U;

export function UiGlyph({ name, className = "size-4", strokeWidth = 1.6, ...rest }: { name: UiGlyphName } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      {U[name]}
    </svg>
  );
}

/** Spinner that morphs into a check (running → done) or an x (failed) in the same 16px box. */
export function StatusMark({ status, className = "size-3.5" }: { status: "running" | "done" | "failed"; className?: string }) {
  return (
    <span className={`ct-mark ${className}`} data-s={status} aria-hidden>
      <span className="ct-mark-spin">
        <svg viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="1.8" />
          <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </span>
      <svg viewBox="0 0 16 16" className="ct-mark-ok"><path d="M3.5 8.4l3 3 6-6.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" pathLength={1} /></svg>
      <svg viewBox="0 0 16 16" className="ct-mark-bad"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" pathLength={1} /></svg>
    </span>
  );
}
