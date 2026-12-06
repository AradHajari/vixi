"use client";
import { useEffect, useState } from "react";

export type OsChoice = { os: "mac" | "windows" | "linux"; label: string; url: string };

/** Picks the visitor's desktop OS from the user agent. Phones and unknowns keep the default (macOS). */
function detect(): OsChoice["os"] | null {
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return null;
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac/i.test(ua)) return "mac";
  if (/Linux|X11|CrOS/i.test(ua)) return "linux";
  return null;
}

/**
 * The hero's primary download: renders the macOS button on the server, then swaps to the visitor's OS after
 * hydration. The pill has a minimum width wide enough for every label, so the swap never shifts the layout.
 */
export function OsDownloadButton({ choices }: { choices: OsChoice[] }) {
  const [os, setOs] = useState<OsChoice["os"]>("mac");
  useEffect(() => {
    const id = requestAnimationFrame(() => { const d = detect(); if (d) setOs(d); });
    return () => cancelAnimationFrame(id);
  }, []);
  const c = choices.find((x) => x.os === os) ?? choices[0]!;
  return (
    <a href={c.url} className="btn-pill btn-pill-primary btn-pill-lg min-w-[256px]" data-os={c.os}>
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M4.5 19.5h15" />
      </svg>
      {c.label}
    </a>
  );
}
