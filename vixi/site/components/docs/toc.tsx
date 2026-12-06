"use client";
import { useEffect, useState } from "react";
import { cx } from "@/lib/cx";
import { Glyph } from "./docs-icons";

type Item = readonly [id: string, title: string];

/** "On this page": a sticky list with the section being read highlighted (wide screens), or a compact disclosure. */
export function Toc({ items, label, inline = false }: { items: readonly Item[]; label: string; inline?: boolean }) {
  const [active, setActive] = useState(items[0]?.[0] ?? "");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (inline) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      let current = items[0]?.[0] ?? "";
      for (const [id] of items) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= 130) current = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = items[items.length - 1]?.[0] ?? current;
      setActive(current);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [items, inline]);

  if (inline) {
    return (
      <nav aria-label={label} className="my-6 border-y border-line">
        <button type="button" aria-expanded={open} aria-controls="docs-toc-list" onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 w-full items-center gap-2 text-[14px] font-medium text-ink">
          <Glyph name="list" className="text-muted" />
          <span className="flex-1 text-start">{label}</span>
          <span className="text-[13px] font-normal text-muted">{items.length}</span>
          <Glyph name="chevron" className={cx("text-muted transition-transform duration-200", open && "rotate-90")} />
        </button>
        <ul id="docs-toc-list" hidden={!open} className="m-0 list-none p-0 pb-2">
          {items.map(([id, title]) => (
            <li key={id} className="m-0">
              <a href={`#${id}`} onClick={() => setOpen(false)} className="docs-plain flex min-h-10 items-center border-s border-line ps-4 text-[14px] !text-muted hover:border-ink hover:!text-ink">{title}</a>
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="sticky top-14 pt-10">
      <p className="mb-3 flex items-center gap-2 text-[12.5px] font-medium text-ink"><Glyph name="list" className="size-3.5 text-muted" />{label}</p>
      <ul className="docs-noscroll relative max-h-[calc(100dvh-180px)] overflow-y-auto border-s border-line">
        {items.map(([id, title]) => {
          const on = active === id;
          return (
            <li key={id}>
              <a href={`#${id}`} aria-current={on ? "location" : undefined}
                className={cx("-ms-px block border-s py-[5px] ps-3.5 text-[13px] leading-snug transition-colors", on ? "border-iris font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
                {title}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
