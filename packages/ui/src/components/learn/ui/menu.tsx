"use client";
// Small popover menu (button + items). Closes on outside click, Escape and after a pick; arrow keys move focus.
import { ChatLink as Link } from "../overlay/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cx } from "../../ui";
import { LearnGlyph } from "./glyphs";
import { TOOLS, type ToolKey } from "./tokens";
import { useBackClose } from "../../../lib/back-stack";

export interface MenuItem { key: string; label: string; hint?: string; tool?: ToolKey; glyph?: string; href?: string; onSelect?: () => void; danger?: boolean; disabled?: boolean }

export function Menu({ label, items, children, buttonClassName, buttonLabel, align = "right", testid, className }: {
  /** Accessible name of the menu. */
  label: string; items: MenuItem[];
  /** Trigger button content and class. */
  children: ReactNode; buttonClassName?: string; buttonLabel?: string;
  align?: "left" | "right"; testid?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useBackClose(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); (box.current?.querySelector("[aria-haspopup]") as HTMLElement | null)?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const els = Array.from(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? []);
        const i = els.indexOf(document.activeElement as HTMLElement);
        els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus());
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={box} className={cx("relative", className)}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={buttonLabel} data-testid={testid} className={buttonClassName}>
        {children}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className={cx("menu vx-pop absolute top-full z-30 mt-1.5 w-64 origin-top", align === "right" ? "end-0" : "start-0")}>
          {items.map((it) => {
            const tool = it.tool ? TOOLS[it.tool] : null;
            const inner = (
              <>
                {tool ? (
                  <LearnGlyph name={it.glyph ?? tool.glyph} />
                ) : it.glyph ? <LearnGlyph name={it.glyph} /> : null}
                <span className="min-w-0 flex-1">
                  <span className="block">{it.label}</span>
                  {it.hint && <span className="menu-hint">{it.hint}</span>}
                </span>
              </>
            );
            const cls = cx("menu-item", it.danger && "menu-item-danger");
            return it.href ? (
              <Link key={it.key} href={it.href} role="menuitem" data-item={it.key} className={cls} onClick={() => setOpen(false)}>{inner}</Link>
            ) : (
              <button key={it.key} type="button" role="menuitem" data-item={it.key} aria-disabled={it.disabled} className={cls} onClick={() => { setOpen(false); it.onSelect?.(); }}>{inner}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}
