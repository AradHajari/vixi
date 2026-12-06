"use client";
import { useState } from "react";
import { cx } from "@/lib/cx";

/** Copies `text` to the clipboard and says so for two seconds (announced to screen readers). */
export function CopyButton({ text, label, done, className }: { text: string; label: string; done: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
      }}
      className={cx("min-h-8 rounded-[8px] px-2.5 text-[12.5px] font-medium", className)}
    >
      <span aria-live="polite">{copied ? done : label}</span>
    </button>
  );
}
