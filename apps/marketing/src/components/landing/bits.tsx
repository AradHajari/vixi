import type { ReactNode } from "react";
import { cx } from "../../ui/cx";

const S = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

export function CheckIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-4", className)} aria-hidden {...S} strokeWidth={2}>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

const ICONS = {
  eye: (
    <>
      <path {...S} d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle {...S} cx="12" cy="12" r="2.8" />
    </>
  ),
  pencil: <path {...S} d="M4.5 19.5h4l10-10a2.8 2.8 0 0 0-4-4l-10 10zM13.5 6.5l4 4" />,
  trash: (
    <path {...S} d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" />
  ),
  shield: (
    <path {...S} d="M12 3.2 19 6v5.2c0 4.4-3 8.3-7 9.6-4-1.3-7-5.2-7-9.6V6zM9 12l2.2 2.2L15.2 10" />
  ),
  lock: (
    <>
      <rect {...S} x="5" y="10.5" width="14" height="10" rx="2.2" />
      <path {...S} d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" />
    </>
  ),
  terminal: (
    <>
      <rect {...S} x="3.5" y="5" width="17" height="14" rx="2.4" />
      <path {...S} d="m7.5 10 2.6 2.2-2.6 2.2M12.5 15h4" />
    </>
  ),
  plug: <path {...S} d="M9 3.8v4.4M15 3.8v4.4M6.4 8.2h11.2V12a5.6 5.6 0 0 1-11.2 0zM12 17.6v2.8" />,
  user: (
    <>
      <circle {...S} cx="12" cy="8" r="3.8" />
      <path {...S} d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" />
    </>
  ),
  swap: (
    <path
      {...S}
      d="M4.5 11.5V10a4 4 0 0 1 4-4h11m-3-3 3 3-3 3M19.5 12.5V14a4 4 0 0 1-4 4h-11m3 3-3-3 3-3"
    />
  ),
  dial: (
    <>
      <circle {...S} cx="12" cy="12" r="8.5" />
      <path {...S} d="M12 12 16.2 8" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    </>
  ),
  globe: (
    <>
      <circle {...S} cx="12" cy="12" r="8.5" />
      <path
        {...S}
        d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z"
      />
    </>
  ),
  android: (
    <>
      <rect {...S} x="6.5" y="2.8" width="11" height="18.4" rx="2.6" />
      <path {...S} d="M10.5 18h3" />
    </>
  ),
  windows: (
    <>
      <rect {...S} x="3.5" y="4.5" width="17" height="13" rx="2" />
      <path {...S} d="M12 4.5v13M3.5 11h17M8.5 20.5h7" />
    </>
  ),
  laptop: (
    <>
      <rect {...S} x="4.5" y="5" width="15" height="10.5" rx="1.8" />
      <path {...S} d="M2.5 18.8h19" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cx("size-6", className)} aria-hidden focusable="false">
      {ICONS[name]}
    </svg>
  );
}
