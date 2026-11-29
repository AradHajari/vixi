"use client";
// Drag-and-drop target shared by chat (the composer) and Work (a Space page): a depth-counted drop zone that shows a
// dimmed card while files hover over it, plus helpers to read files from a DataTransfer.
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useT } from "./i18n/provider";
import { cx } from "./ui";
import "./drop-zone.css";

/** Files from a DataTransfer (drop or paste), skipping directories and non-file items. */
export function filesOf(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.items?.length) {
    const out: File[] = [];
    for (const item of Array.from(dt.items)) {
      if (item.kind !== "file") continue;
      const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
      if (entry?.isDirectory) continue;
      const f = item.getAsFile();
      if (f) out.push(f);
    }
    return out;
  }
  return Array.from(dt.files ?? []);
}

/** True when a drag carries files (not text or links), so selecting text on the page still works. */
export const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** Wraps an area that accepts dropped files; shows a dimmed card while files hover over it. Title and hint default to chat's copy. */
export function DropZone({ onFiles, children, className, title, hint, disabled }: {
  onFiles: (files: File[]) => void; children: ReactNode; className?: string; title?: ReactNode; hint?: ReactNode; disabled?: boolean;
}) {
  const t = useT("app.chat.attachments");
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  useEffect(() => {
    if (!over) return;
    // A drag that leaves the window without a dragleave on us (Esc, drop elsewhere).
    const reset = () => { depth.current = 0; setOver(false); };
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => { window.removeEventListener("dragend", reset); window.removeEventListener("drop", reset); };
  }, [over]);
  if (disabled) return <>{children}</>;
  return (
    <div
      className={cx("relative", className)}
      onDragEnter={(e) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current++; setOver(true); }}
      onDragOver={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
      onDragLeave={(e) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = filesOf(e.dataTransfer);
        if (files.length) onFiles(files);
      }}
    >
      {children}
      <div className="drop-overlay pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-bg/70 p-6 backdrop-blur-[2px]" data-on={over} aria-hidden={!over}>
        <div className="drop-overlay-card flex w-full max-w-md flex-col items-center gap-3 rounded-[28px] border-[1.5px] border-dashed border-iris/45 bg-surface px-8 py-10 text-center shadow-[var(--shadow)]">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M4.5 14.5v3A2.5 2.5 0 0 0 7 20h10a2.5 2.5 0 0 0 2.5-2.5v-3" />
            </svg>
          </span>
          <p className="font-display text-[19px] font-semibold tracking-[-0.02em] text-text">{title ?? t("dropTitle")}</p>
          <p className="text-fs-13 text-muted">{hint ?? t("dropHint")}</p>
        </div>
      </div>
    </div>
  );
}
