"use client";
// Small monochrome OS marks for device rows, chips and tiles (the cloud gets its own mark). currentColor, 16-unit grid.
import type { SVGProps } from "react";
import { osKind, type OsKind } from "../../../lib/devices-ui";
import { cx } from "../../ui";

const PATHS: Record<OsKind | "cloud", React.ReactNode> = {
  // Apple: one filled silhouette, readable at 12 px.
  macos: <path fill="currentColor" stroke="none" d="M11.2 8.5c0-1.5 1.2-2.2 1.3-2.3-.7-1-1.8-1.2-2.2-1.2-.9-.1-1.8.6-2.3.6-.5 0-1.2-.5-2-.5-1 0-2 .6-2.5 1.6-1.1 1.9-.3 4.6.8 6.1.5.7 1.1 1.6 1.9 1.5.8 0 1-.5 2-.5s1.2.5 2 .5c.8 0 1.3-.8 1.8-1.5.6-.8.8-1.6.8-1.7 0 0-1.6-.6-1.6-2.6ZM9.7 4c.4-.5.7-1.2.6-1.9-.6 0-1.3.4-1.8.9-.4.4-.7 1.1-.6 1.8.7.1 1.4-.3 1.8-.8Z" />,
  windows: <path fill="currentColor" stroke="none" d="M2.5 3.7 7 3.1v4.4H2.5zM7.8 3 13.5 2.2v5.3H7.8zM2.5 8.4H7v4.4l-4.5-.6zM7.8 8.4h5.7v5.4L7.8 13z" />,
  // Linux: a terminal-prompt mark (a penguin does not read at this size).
  linux: <><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M5 6.5 7 8l-2 1.5M8.5 10h2.5" /></>,
  other: <><rect x="2.5" y="3.5" width="11" height="7.5" rx="1.3" /><path d="M1.5 13.2h13" /></>,
  cloud: <path d="M4.6 12.5a2.8 2.8 0 0 1-.4-5.6 3.9 3.9 0 0 1 7.5-.9 2.9 2.9 0 0 1 .3 6.5z" />,
};

/** `os` = the device's OS string (or "cloud"). */
export function OsGlyph({ os, className = "size-3.5", ...rest }: { os: string | null | undefined } & SVGProps<SVGSVGElement>) {
  const k: OsKind | "cloud" = os === "cloud" ? "cloud" : osKind(os);
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cx("shrink-0", className)} {...rest}>
      {PATHS[k]}
    </svg>
  );
}

/** Online dot (a ring keeps it legible over any background). */
export function OnlineDot({ online, live, className }: { online?: boolean; live?: boolean; className?: string }) {
  return (
    <span aria-hidden className={cx("lv-dot", online === false ? "is-off" : live ? "is-live" : "is-on", className)} />
  );
}
