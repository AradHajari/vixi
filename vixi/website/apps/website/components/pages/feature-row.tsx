import type { ReactNode } from "react";
import { Eyebrow, Reveal } from "@/components/marketing";
import { cx } from "@vixi/ui/lib/cx";

/** Text + visual, two columns on desktop (visual first on phones is never used: text always leads). */
export function FeatureRow({
  eyebrow, title, children, visual, reverse = false, className, id,
}: { eyebrow?: ReactNode; title: ReactNode; children?: ReactNode; visual: ReactNode; reverse?: boolean; className?: string; id?: string }) {
  return (
    <div id={id} className={cx("grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20", className)}>
      <Reveal className={cx("max-w-[520px]", reverse && "lg:order-2")}>
        {eyebrow && <Eyebrow className="mb-3">{eyebrow}</Eyebrow>}
        <h2 className="font-display text-[clamp(34px,4.2vw,54px)] font-semibold leading-[1.06] tracking-[-0.032em] text-ink [text-wrap:balance]">{title}</h2>
        {children && <div className="body-lg mt-5 space-y-4 text-muted">{children}</div>}
      </Reveal>
      <Reveal index={2} className={cx("min-w-0", reverse && "lg:order-1")}>{visual}</Reveal>
    </div>
  );
}

/** A short list of checked points. */
export function Checks({ items, className }: { items: readonly ReactNode[]; className?: string }) {
  return (
    <ul className={cx("space-y-3", className)}>
      {items.map((it, i) => (
        <li key={i} className="flex gap-3 text-[16px] leading-[1.45] text-ink">
          <svg viewBox="0 0 20 20" className="mt-[2px] size-[18px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="10" cy="10" r="8.2" opacity=".35" /><path d="m6.4 10.2 2.4 2.3 4.8-5" />
          </svg>
          <span>{it}</span>
        </li>
      ))}
    </ul>
  );
}
