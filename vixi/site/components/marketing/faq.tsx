import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

export type FaqItem = { q: string; a: ReactNode };

/** Questions as native <details> rows: hairlines between, a + that turns into ×. Works without JS. */
export function Faq({ items, className }: { items: FaqItem[]; className?: string }) {
  return (
    <div className={cx("faq mx-auto max-w-[980px] border-t border-line", className)}>
      {items.map((item) => (
        <details key={item.q} className="group border-b border-line">
          <summary className="flex min-h-[84px] items-center justify-between gap-6 py-5 font-display text-[clamp(18px,1.6vw,21px)] font-semibold tracking-[-0.018em] text-ink">
            {item.q}
            <span className="faq-plus" aria-hidden>
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
            </span>
          </summary>
          <div className="max-w-[760px] pb-7 pe-14 text-[17px] leading-[1.6] text-muted">{item.a}</div>
        </details>
      ))}
    </div>
  );
}
