import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

/** One line-icon set for the whole site: 24-unit grid, 1.8 stroke, round caps. */
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const ICONS = {
  code: <path {...S} d="m9 8-4 4 4 4M15 8l4 4-4 4M13.2 6.5l-2.4 11" />,
  mail: <><rect {...S} x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path {...S} d="m4.5 7.5 7.5 5.5 7.5-5.5" /></>,
  calendar: <><rect {...S} x="3.5" y="5" width="17" height="15" rx="2.5" /><path {...S} d="M3.5 9.5h17M8 3.2V6.5M16 3.2V6.5M7.5 13h2M11 13h2M14.5 13h2M7.5 16.5h2M11 16.5h2" /></>,
  chat: <><path {...S} d="M5.5 4.5h13a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H11l-4.5 3.5V17H5.5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z" /><path {...S} d="M8 9h8M8 12.5h5" /></>,
  plane: <path {...S} d="M10.2 13.6 4 11.7l1.3-1.3 7 .6 3.9-4a1.9 1.9 0 0 1 2.7 2.7l-4 3.9.6 7-1.3 1.3-1.9-6.2-2.6 2.5v2.1l-1.1 1.1-1-2.9-2.9-1 1.1-1.1h2.1z" />,
  card: <><rect {...S} x="3" y="5.5" width="18" height="13" rx="2.5" /><path {...S} d="M3 10h18M7 14.5h4" /></>,
  branch: <><circle {...S} cx="7" cy="5.5" r="2" /><circle {...S} cx="7" cy="18.5" r="2" /><circle {...S} cx="17" cy="7.5" r="2" /><path {...S} d="M7 7.5v9M17 9.5c0 4-4 4.5-8.6 7.3" /></>,
  brain: <path {...S} d="M12 5.5v13M12 5.5a3 3 0 0 0-5.6-1.2A3.2 3.2 0 0 0 4 9a3.3 3.3 0 0 0 .6 5.8A3.4 3.4 0 0 0 9 19.6a3 3 0 0 0 3-1.1M12 5.5a3 3 0 0 1 5.6-1.2A3.2 3.2 0 0 1 20 9a3.3 3.3 0 0 1-.6 5.8 3.4 3.4 0 0 1-4.4 4.8 3 3 0 0 1-3-1.1M8.5 10.5c1 .2 2-.3 2.5-1M15.5 10.5c-1 .2-2-.3-2.5-1M8 15c1-.6 2.2-.5 3 .3M16 15c-1-.6-2.2-.5-3 .3" />,
  devices: <><rect {...S} x="2.5" y="5" width="13" height="9.5" rx="1.6" /><path {...S} d="M1.5 17.5h11" /><rect {...S} x="16.5" y="8" width="5" height="10" rx="1.4" /></>,
  bag: <path {...S} d="M5.5 8.5h13l-1 11.5h-11zM9 8.5V7a3 3 0 0 1 6 0v1.5" />,
  globe: <><circle {...S} cx="12" cy="12" r="8.5" /><path {...S} d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z" /></>,
  phone: <><rect {...S} x="6.5" y="2.8" width="11" height="18.4" rx="2.6" /><path {...S} d="M10.5 18h3" /></>,
  laptop: <><rect {...S} x="4.5" y="5" width="15" height="10.5" rx="1.8" /><path {...S} d="M2.5 18.8h19" /></>,
  desktop: <><rect {...S} x="3" y="4" width="18" height="12.5" rx="2" /><path {...S} d="M9 20h6M12 16.5V20" /></>,
  shield: <path {...S} d="M12 3.2 19 6v5.2c0 4.4-3 8.3-7 9.6-4-1.3-7-5.2-7-9.6V6zM9 12l2.2 2.2L15.2 10" />,
  lock: <><rect {...S} x="5" y="10.5" width="14" height="10" rx="2.2" /><path {...S} d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" /></>,
  eye: <><path {...S} d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle {...S} cx="12" cy="12" r="2.8" /></>,
  pencil: <path {...S} d="M4.5 19.5h4l10-10a2.8 2.8 0 0 0-4-4l-10 10zM13.5 6.5l4 4" />,
  trash: <path {...S} d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" />,
  dial: <><circle {...S} cx="12" cy="12" r="8.5" /><path {...S} d="M12 12 16.2 8" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /></>,
  seal: <><circle {...S} cx="12" cy="10" r="6" /><path {...S} d="m9.6 10 1.7 1.7 3.2-3.4M8.6 15l-1.6 5.5 5-2 5 2-1.6-5.5" /></>,
  spark: <path {...S} d="M12 3.5c.6 4.3 2.2 5.9 6.5 6.5-4.3.6-5.9 2.2-6.5 6.5-.6-4.3-2.2-5.9-6.5-6.5 4.3-.6 5.9-2.2 6.5-6.5zM18.5 15.5c.3 1.9 1 2.7 3 3-2 .3-2.7 1-3 3-.3-2-1-2.7-3-3 2-.3 2.7-1.1 3-3z" />,
  search: <><circle {...S} cx="11" cy="11" r="6.5" /><path {...S} d="m20 20-4.4-4.4" /></>,
  folder: <path {...S} d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  file: <><path {...S} d="M6.5 3.5h7l4 4v13h-11z" /><path {...S} d="M13.5 3.5v4h4M9 12.5h6M9 16h4" /></>,
  hash: <path {...S} d="M9.5 4 8 20M16 4l-1.5 16M4.5 9h15.5M4 15h15.5" />,
  music: <><path {...S} d="M9 17.5V6l10-2v11.5" /><circle {...S} cx="6.5" cy="17.5" r="2.5" /><circle {...S} cx="16.5" cy="15.5" r="2.5" /></>,
  asterisk: <path {...S} d="M12 3.5v17M4.6 7.75l14.8 8.5M4.6 16.25l14.8-8.5" />,
  braces: <path {...S} d="M8.5 4.5c-2 0-2.5 1-2.5 2.5v2.3c0 1.3-.7 2.2-2 2.7 1.3.5 2 1.4 2 2.7V17c0 1.5.5 2.5 2.5 2.5M15.5 4.5c2 0 2.5 1 2.5 2.5v2.3c0 1.3.7 2.2 2 2.7-1.3.5-2 1.4-2 2.7V17c0 1.5-.5 2.5-2.5 2.5" />,
  terminal: <><rect {...S} x="3" y="4.5" width="18" height="15" rx="2.5" /><path {...S} d="m7 9.5 3 2.5-3 2.5M12.5 15H17" /></>,
  send: <path {...S} d="M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4z" />,
  whatsapp: <><path {...S} d="M4.5 19.5 5.6 16A8 8 0 1 1 8 18.4z" /><path {...S} d="M9.2 8.6c-.3.8 0 2.2 1.4 3.6s2.8 1.7 3.6 1.4l.8-1.1-1.6-1-.8.6c-.6-.3-1.3-1-1.6-1.6l.6-.8-1-1.6z" /></>,
  clock: <><circle {...S} cx="12" cy="12" r="8.5" /><path {...S} d="M12 7.5V12l3 2" /></>,
  check: <path {...S} d="m5 12.5 4.5 4.5L19 7.5" />,
  user: <><circle {...S} cx="12" cy="8.5" r="3.8" /><path {...S} d="M4.8 20c.8-3.7 3.6-5.6 7.2-5.6s6.4 1.9 7.2 5.6" /></>,
  users: <><circle {...S} cx="9" cy="8.5" r="3.4" /><path {...S} d="M2.8 19.5c.7-3.3 3.1-5 6.2-5s5.5 1.7 6.2 5M15.5 5.3a3.4 3.4 0 0 1 0 6.4M17.5 14.8c2 .6 3.3 2.2 3.7 4.7" /></>,
  server: <><rect {...S} x="3.5" y="4" width="17" height="7" rx="2" /><rect {...S} x="3.5" y="13" width="17" height="7" rx="2" /><path {...S} d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" /></>,
  cloud: <path {...S} d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.6A3.8 3.8 0 0 1 17.5 18.5z" />,
  download: <path {...S} d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M4.5 19.5h15" />,
  mic: <><rect {...S} x="9" y="3.5" width="6" height="11" rx="3" /><path {...S} d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" /></>,
  bolt: <path {...S} d="M13 3 5 13.5h6L10.5 21 19 10h-6z" />,
  repeat: <path {...S} d="M4.5 11.5V10a4 4 0 0 1 4-4h11m-3-3 3 3-3 3M19.5 12.5V14a4 4 0 0 1-4 4h-11m3 3-3-3 3-3" />,
  layers: <path {...S} d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8zM3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5" />,
  key: <><circle {...S} cx="8" cy="15" r="4" /><path {...S} d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2" /></>,
  heart: <path {...S} d="M12 19.5S4 15 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15 12 19.5 12 19.5z" />,
  map: <path {...S} d="m9 4.5-5.5 2v13l5.5-2 6 2 5.5-2v-13l-5.5 2zM9 4.5v13M15 6.5v13" />,
  apple: <path fill="currentColor" d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.2-2.8.8-3.5.8s-1.8-.8-3-.8C7 7.3 5.6 8.2 4.8 9.6c-1.6 2.8-.4 6.9 1.1 9.2.8 1.1 1.7 2.3 2.9 2.3 1.2 0 1.6-.8 3-.8s1.8.8 3 .7c1.3 0 2-1.1 2.8-2.2.9-1.3 1.2-2.5 1.3-2.6-.1 0-2.5-1-2.5-3.6zM14.2 5.8c.6-.8 1.1-1.8 1-2.8-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.7-1 2.7 1 .1 2-.5 2.7-1.3z" />,
  windows: <path fill="currentColor" d="M3.5 5.6 10.4 4.6v6.7H3.5zM11.3 4.5 20.5 3.2v8.1h-9.2zM3.5 12.2h6.9v6.7L3.5 18zM11.3 12.2h9.2v8.6l-9.2-1.3z" />,
  linux: <><path {...S} d="M12 3.5c-2.2 0-3.3 1.8-3.3 4 0 1.6-.6 2.6-1.6 4-1.2 1.6-2.1 3.6-1.4 5.6M12 3.5c2.2 0 3.3 1.8 3.3 4 0 1.6.6 2.6 1.6 4 1.2 1.6 2.1 3.6 1.4 5.6" /><path {...S} d="M6 18.5c1.2.2 2.2 1.5 3.3 1.8 1.1.3 1.6-.7 2.7-.7s1.6 1 2.7.7c1.1-.3 2.1-1.6 3.3-1.8M10.3 7.2h.01M13.7 7.2h.01M10.8 9.3c.8.5 1.6.5 2.4 0" /></>,
  android: <><path {...S} d="M6 10.5h12v7a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 17.5zM6 10.5a6 6 0 0 1 12 0M8 4.5l1.4 2M16 4.5l-1.4 2M3.8 11.5v4.5M20.2 11.5v4.5M9.5 19v2M14.5 19v2" /><path fill="currentColor" d="M9.8 8.3a.7.7 0 1 1-1.4 0 .7.7 0 0 1 1.4 0zM15.6 8.3a.7.7 0 1 1-1.4 0 .7.7 0 0 1 1.4 0z" /></>,
  github: <path fill="currentColor" d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.7-.2.7-.5v-1.8c-2.7.6-3.2-1.1-3.2-1.1-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1 2.9.8.1-.6.3-1 .6-1.3-2.1-.2-4.3-1.1-4.3-4.7 0-1 .4-1.9 1-2.6-.1-.2-.4-1.2.1-2.5 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.3.2 2.3.1 2.5.6.7 1 1.6 1 2.6 0 3.6-2.2 4.4-4.3 4.7.3.3.6.9.6 1.8v2.6c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5z" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className, label }: { name: IconName; className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cx(!/(^|\s)!?size-/.test(className ?? "") && "size-6", "shrink-0", className)} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      {ICONS[name]}
    </svg>
  );
}

/** An icon on a small rounded tile with a hairline (feature lists, use-case cards). */
export function IconTile({ name, size = 40, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <span className={cx("icon-tile shrink-0 rounded-[12px] bg-paper text-ink", className)} style={{ width: size, height: size }}>
      <Icon name={name} className="size-[18px]" />
    </span>
  );
}

/** A small filled green check disc ("done"). */
export function DoneDot({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cx("inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-white", className)}>
      <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m3.5 8.4 2.9 2.9 6.1-6.6" /></svg>
    </span>
  );
}
