"use client";
import { useState } from "react";

/** A dark command card with a Copy button. The command stays selectable text without JS. */
export function CopyCommand({ command, title, copy, copied }: { command: string; title: string; copy: string; copied: string }) {
  const [done, setDone] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setDone(true);
      window.setTimeout(() => setDone(false), 1800);
    } catch {
      /* clipboard blocked: the text is still selectable */
    }
  };
  return (
    <div className="mx-auto max-w-[860px] overflow-hidden rounded-[24px] bg-[#0B0B10] text-[#E6E6EB]">
      <div className="flex items-center justify-between gap-3 pb-1 pt-3 ps-6 pe-3">
        <p className="text-[14px] font-medium text-white/70">{title}</p>
        <button type="button" onClick={onCopy} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-[14px] font-medium text-white transition-colors hover:bg-white/15">
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {done ? <path d="m3.5 8.4 2.9 2.9 6.1-6.6" /> : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" /></>}
          </svg>
          <span aria-live="polite">{done ? copied : copy}</span>
        </button>
      </div>
      <pre tabIndex={0} aria-label={title} className="overflow-x-auto px-6 pb-6 pt-3 font-mono text-[13.5px] leading-[1.7]"><code><span className="select-none text-white/40">$ </span>{command}</code></pre>
    </div>
  );
}
