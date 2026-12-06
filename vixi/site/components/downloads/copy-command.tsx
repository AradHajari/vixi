"use client";
import { useState } from "react";

/** A dark command card with a Copy button (falls back to selecting the text if the clipboard is blocked). */
export function CopyCommand({ command, label, copy, copied }: { command: string; label: string; copy: string; copied: string }) {
  const [done, setDone] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setDone(true);
      window.setTimeout(() => setDone(false), 1800);
    } catch {
      const el = document.getElementById("selfhost-cmd");
      if (el) window.getSelection()?.selectAllChildren(el);
    }
  };
  return (
    <div className="rounded-[28px] bg-[#0b0b10] p-5 text-[#f5f5f7] sm:px-5 sm:py-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-[14px] text-white/85">{label}</p>
        <button type="button" onClick={onCopy} className="inline-flex min-h-11 items-center rounded-full bg-white/10 px-4 text-[14px] font-medium text-white transition-colors hover:bg-white/15" aria-live="polite">
          {done ? copied : copy}
        </button>
      </div>
      <pre className="mt-3 overflow-x-auto pb-1 font-mono text-[13px] leading-6 text-white/90"><code id="selfhost-cmd">{command}</code></pre>
    </div>
  );
}
