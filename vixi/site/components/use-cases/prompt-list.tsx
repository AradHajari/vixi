"use client";
import { useState } from "react";

/** Example requests as rows with a Copy button. "Hey Vixi," is muted so the request reads first. */
export function PromptList({ prompts, copy, copied, copyLabel }: { prompts: string[]; copy: string; copied: string; copyLabel: string }) {
  const [done, setDone] = useState<number | null>(null);
  const onCopy = async (i: number, text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { return; }
    setDone(i);
    window.setTimeout(() => setDone((d) => (d === i ? null : d)), 1600);
  };
  return (
    <ul className="grid gap-3">
      {prompts.map((p, i) => {
        const m = /^(Hey Vixi,\s*)?(.*)$/.exec(p);
        return (
          <li key={p} className="flex items-center justify-between gap-5 rounded-[20px] bg-paper px-5 py-4 ring-1 ring-line sm:px-6 sm:py-5">
            <span className="text-[17px] leading-snug tracking-[-0.01em] text-ink sm:text-[18px]">
              {m?.[1] && <span className="text-muted">{m[1]}</span>}
              {m?.[2] ?? p}
            </span>
            <button
              type="button"
              onClick={() => onCopy(i, p)}
              aria-label={copyLabel.replace("{prompt}", p)}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-muted ring-1 ring-line transition-colors hover:text-ink"
            >
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                {done === i ? <path d="m3.5 8.4 2.9 2.9 6.1-6.6" /> : <><rect x="5" y="5" width="8.5" height="8.5" rx="2" /><path d="M11 3.5V3a.5.5 0 0 0-.5-.5h-7A1 1 0 0 0 2.5 3.5v7a.5.5 0 0 0 .5.5h.5" /></>}
              </svg>
              <span aria-live="polite">{done === i ? copied : copy}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
