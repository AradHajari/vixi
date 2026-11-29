"use client";
// A small popover menu (composer "+", study mode, conversation ⋯): closes on outside click, Esc and pick.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../../ui";
import { useBackClose } from "../../../lib/back-stack";

export function MenuButton({ label, button, children, align = "left", side = "bottom", className, buttonClassName, testid, disabled, title }: {
  label: string; button: ReactNode; children: (close: () => void) => ReactNode;
  align?: "left" | "right"; side?: "top" | "bottom"; className?: string; buttonClassName?: string; testid?: string; disabled?: boolean; title?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useBackClose(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    // Focus the first item for keyboard users.
    box.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("touchstart", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not([disabled])") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={box} className={cx("relative", className)}>
      <button type="button" aria-label={label} title={title ?? label} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
        onClick={() => setOpen((v) => !v)} className={buttonClassName} data-testid={testid}>
        {button}
      </button>
      {open && (
        <div role="menu" aria-label={label} onKeyDown={onMenuKey}
          className={cx("menu vx-pop absolute z-40 min-w-56",
            align === "right" ? "end-0" : "start-0", side === "top" ? "bottom-full mb-2 origin-bottom" : "top-full mt-1.5 origin-top")}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon, label, hint, onClick, checked, testid, disabled }: {
  icon?: ReactNode; label: ReactNode; hint?: ReactNode; onClick: () => void; checked?: boolean; testid?: string; disabled?: boolean;
}) {
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} onClick={onClick} data-testid={testid} disabled={disabled}
      className="menu-item">
      {icon && <span className="menu-icon">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {hint && <span className="menu-hint">{hint}</span>}
      </span>
      {checked && <svg viewBox="0 0 24 24" className="menu-check" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
    </button>
  );
}
