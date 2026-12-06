"use client";
import { useEffect, useState } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";
import { ScrollStrip } from "./scroll-strip";

/**
 * "On this page" nav. Desktop: a sticky vertical list with the current section highlighted.
 * Phone: a horizontal, scrollable row of chips. One <nav> landmark either way.
 */
export function SideNav({ items, label: labelProp, title }: { items: ReadonlyArray<readonly [string, string]>; label?: string; title?: string }) {
  const t = useT("pageVisuals.sideNav");
  const label = labelProp ?? t("label");
  const [active, setActive] = useState<string>(items[0]?.[0] ?? "");
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const line = 140; // px below the viewport top that counts as "reading here"
      let current = items[0]?.[0] ?? "";
      for (const [id] of items) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      // at the very bottom, the last section is the one being read
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = items[items.length - 1]?.[0] ?? current;
      setActive(current);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [items]);

  return (
    <nav aria-label={label} className="min-w-0 lg:sticky lg:top-[88px] lg:self-start">
      {title && <p className="mb-3 hidden text-[12px] font-semibold uppercase tracking-[0.06em] text-faint-text lg:block">{title}</p>}
      {/* Phone: 44 px pills in a snap strip with edge fades, the current one centred. Desktop: the vertical rail. */}
      <ScrollStrip as="ul" className="-mx-[var(--gutter)] flex scroll-px-[var(--gutter)] gap-2 px-[var(--gutter)] pb-1 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:border-s lg:border-line lg:px-0 lg:pb-0 lg:[-webkit-mask-image:none] lg:[mask-image:none]">
        {items.map(([id, text]) => {
          const on = active === id;
          return (
            <li key={id} className="shrink-0 snap-center lg:snap-none">
              <a
                href={`#${id}`}
                aria-current={on ? "location" : undefined}
                className={cx(
                  "flex min-h-11 items-center whitespace-nowrap rounded-full px-4 text-[14px] tracking-[-0.01em] transition-colors duration-200 ease-out",
                  "lg:-ms-px lg:min-h-0 lg:rounded-none lg:border-s lg:bg-transparent lg:py-[7px] lg:ps-4 lg:pe-2 lg:whitespace-normal",
                  on ? "bg-ink text-ink-fg lg:border-ink lg:font-medium lg:text-ink" : "bg-mist text-muted hover:text-ink lg:border-transparent",
                )}
              >
                {text}
              </a>
            </li>
          );
        })}
      </ScrollStrip>
    </nav>
  );
}
