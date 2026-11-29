/**
 * One stacked region docked just below the title bar for the shell's notices (update, computer setup, pairing code).
 * Each Notice is a floating pill (or a card: `shape="card"`) that rises in (.vx-rise) and pops out (.pop), both from
 * @vixi/ui system.css; reduced motion flattens them.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

export const NOTICE_MS = 200;

export function NoticeRegion({ children }: { children: ReactNode }) {
  return <div className="notice-region" data-testid="notice-region">{children}</div>;
}

/** Keeps its last content mounted for NOTICE_MS after `open` turns false, so the exit can play. */
export function Notice({ open, shape = "pill", children }: { open: boolean; shape?: "pill" | "card"; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const last = useRef(children);
  if (open) last.current = children;
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const id = setTimeout(() => setMounted(false), NOTICE_MS);
    return () => clearTimeout(id);
  }, [open]);
  if (!open && !mounted) return null;
  return <div className={open ? "notice pop vx-rise" : "notice pop"} data-shape={shape} data-state={open ? "open" : "closed"}>{open ? children : last.current}</div>;
}

/** The dismiss button every notice shares (32 px, 44 px target). */
export function DismissButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} className="icon-btn" onClick={onClick}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
    </button>
  );
}
