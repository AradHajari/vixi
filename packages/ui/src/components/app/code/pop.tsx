"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../../ui";

/** A small popover that opens downward from its trigger: Esc and outside click close it. `.menu .pop` look from the design system. */
export function Pop({ trigger, children, label, align = "start", className }: {
  trigger: (p: { open: boolean; toggle: () => void; props: { "aria-haspopup": "menu"; "aria-expanded": boolean } }) => ReactNode;
  children: (close: () => void) => ReactNode; label: string; align?: "start" | "end"; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", down); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      {trigger({ open, toggle: () => setOpen((v) => !v), props: { "aria-haspopup": "menu", "aria-expanded": open } })}
      {open && <div role="menu" aria-label={label} data-state="open" className={cx("menu pop", className)} style={{ position: "absolute", top: "calc(100% + 6px)", [align === "start" ? "insetInlineStart" : "insetInlineEnd"]: 0, zIndex: 40, minWidth: 200 }}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
