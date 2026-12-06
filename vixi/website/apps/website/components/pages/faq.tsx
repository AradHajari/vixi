import type { ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";
import { JsonLd, faqLd } from "@/components/seo/json-ld";

export type FaqItem = { q: string; a: ReactNode };

/**
 * Apple-style FAQ: hairline rows, large questions, a plus that turns into a cross. Native <details>, no JS.
 * Emits FAQPage structured data for the items whose answer is text (`structuredData={false}` to opt out).
 */
export function Faq({ items, className, structuredData = true }: { items: readonly FaqItem[]; className?: string; structuredData?: boolean }) {
  const plain = items.filter((it): it is { q: string; a: string } => typeof it.a === "string");
  return (
    <div className={cx("border-t border-line", className)}>
      {structuredData && plain.length > 0 && <JsonLd data={faqLd(plain)} />}
      {items.map((it) => (
        <details key={it.q} className="group border-b border-line">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-6 text-start font-display text-[19px] font-semibold leading-snug tracking-[-0.016em] text-ink sm:text-[21px] [&::-webkit-details-marker]:hidden">
            <span>{it.q}</span>
            <span aria-hidden className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-mist text-ink transition-transform duration-300 ease-[var(--ease-tavix)] group-open:rotate-45 motion-reduce:transition-none">
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 2.5v11M2.5 8h11" /></svg>
            </span>
          </summary>
          <div className="body-lg -mt-1 max-w-[760px] pb-7 pe-12 text-muted">{it.a}</div>
        </details>
      ))}
    </div>
  );
}
