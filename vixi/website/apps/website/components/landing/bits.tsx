import fs from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";

/** True when a file exists under /public (checked at render/build time on the server). */
export function publicFile(rel: string): boolean {
  try {
    return fs.statSync(path.join(process.cwd(), "public", rel)).size > 0;
  } catch {
    return false;
  }
}

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export function CheckIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-4", className)} aria-hidden {...S} strokeWidth={2}>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

/** A filled green check disc ("done"). */
export function DoneDot({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cx("inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-success text-white", className)}>
      <CheckIcon className="size-3.5" />
    </span>
  );
}

export const ICONS = {
  eye: <><path {...S} d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle {...S} cx="12" cy="12" r="2.8" /></>,
  pencil: <path {...S} d="M4.5 19.5h4l10-10a2.8 2.8 0 0 0-4-4l-10 10zM13.5 6.5l4 4" />,
  trash: <path {...S} d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" />,
  shield: <path {...S} d="M12 3.2 19 6v5.2c0 4.4-3 8.3-7 9.6-4-1.3-7-5.2-7-9.6V6zM9 12l2.2 2.2L15.2 10" />,
  lock: <><rect {...S} x="5" y="10.5" width="14" height="10" rx="2.2" /><path {...S} d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" /></>,
  dial: <><circle {...S} cx="12" cy="12" r="8.5" /><path {...S} d="M12 12 16.2 8" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /></>,
  seal: <><circle {...S} cx="12" cy="10" r="6" /><path {...S} d="m9.6 10 1.7 1.7 3.2-3.4M8.6 15l-1.6 5.5 5-2 5 2-1.6-5.5" /></>,
  globe: <><circle {...S} cx="12" cy="12" r="8.5" /><path {...S} d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z" /></>,
  android: <><rect {...S} x="6.5" y="2.8" width="11" height="18.4" rx="2.6" /><path {...S} d="M10.5 18h3" /></>,
  iphone: <><rect {...S} x="6.5" y="2.8" width="11" height="18.4" rx="3" /><path {...S} d="M10.4 5.3h3.2" /></>,
  laptop: <><rect {...S} x="4.5" y="5" width="15" height="10.5" rx="1.8" /><path {...S} d="M2.5 18.8h19" /></>,
  repeat: <path {...S} d="M4.5 11.5V10a4 4 0 0 1 4-4h11m-3-3 3 3-3 3M19.5 12.5V14a4 4 0 0 1-4 4h-11m3 3-3-3 3-3" />,
  spark: <path {...S} d="M12 3.5c.6 4.3 2.2 5.9 6.5 6.5-4.3.6-5.9 2.2-6.5 6.5-.6-4.3-2.2-5.9-6.5-6.5 4.3-.6 5.9-2.2 6.5-6.5zM18.5 15.5c.3 1.9 1 2.7 3 3-2 .3-2.7 1-3 3-.3-2-1-2.7-3-3 2-.3 2.7-1.1 3-3z" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cx("size-6", className)} aria-hidden focusable="false">
      {ICONS[name]}
    </svg>
  );
}

/** A soft, rounded raised card (floating UI). */
export function FloatCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("rounded-[20px] bg-paper/95 p-3.5 shadow-[0_1px_2px_rgba(11,11,16,.06),0_18px_44px_-18px_rgba(20,16,60,.32)] ring-1 ring-line/70 backdrop-blur-xl", className)}>
      {children}
    </div>
  );
}
