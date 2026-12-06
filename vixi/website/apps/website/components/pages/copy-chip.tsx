"use client";
import { useState, type ReactNode } from "react";
import { copyText } from "@vixi/ui/components/ui";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";

/** A button that copies `text` and briefly shows "Copied". Children render the visible content. */
export function CopyChip({ text, label, className, hintClassName, children }: { text: string; label: string; className?: string; hintClassName?: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  const t = useT("pageVisuals.copy");
  return (
    <button
      type="button"
      aria-label={label}
      className={cx("group/copy text-start", className)}
      onClick={async () => { if (await copyText(text)) { setDone(true); setTimeout(() => setDone(false), 1400); } }}
    >
      {children}
      <span aria-live="polite" className="sr-only">{done ? t("copied") : ""}</span>
      <span data-copied={done || undefined} className={cx("pointer-events-none inline-flex h-7 items-center gap-1.5 rounded-full bg-mist px-2.5 text-[12.5px] font-medium text-ink/80 ring-1 ring-inset ring-line transition-colors group-hover/copy:text-ink data-[copied]:text-[color-mix(in_oklab,var(--success)_62%,var(--ink))]", hintClassName)}>
        {done ? (
          <><svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3 8.5 3.2 3L13 4.5" /></svg>{t("copied")}</>
        ) : (
          <><svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><rect x="5" y="5" width="8.5" height="8.5" rx="2" /><path d="M10.5 5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8a1.3 1.3 0 0 0-1.3 1.3v5.4a1.3 1.3 0 0 0 1.3 1.3H5" /></svg>{t("copy")}</>
        )}
      </span>
    </button>
  );
}
