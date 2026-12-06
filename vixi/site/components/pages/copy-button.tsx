"use client";

import { useState } from "react";
import { cx } from "@/lib/cx";

/** Copies `value` to the clipboard and says so for a moment. Labels come from the server page. */
export function CopyButton({ value, label, copied, srLabel, className }: { value: string; label: string; copied: string; srLabel?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      }}
      className={cx("inline-flex h-7 items-center gap-1.5 rounded-full bg-paper px-2.5 text-[12.5px] font-medium text-ink ring-1 ring-line transition-colors hover:bg-cloud", className)}
    >
      <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        {done ? <path d="m3.5 8.4 2.9 2.9 6.1-6.6" /> : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" /></>}
      </svg>
      <span aria-live="polite">{done ? copied : label}</span>
      {srLabel && !done && <span className="sr-only">{srLabel}</span>}
    </button>
  );
}
