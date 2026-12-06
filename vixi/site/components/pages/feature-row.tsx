import type { ReactNode } from "react";
import { Reveal } from "@/components/marketing/reveal";
import { cx } from "@/lib/cx";

/** A circled iris check used in feature lists. */
export function CheckItem({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-3 text-[16px] leading-relaxed text-ink">
      <svg viewBox="0 0 20 20" aria-hidden className="mt-[3px] size-5 shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="10" cy="10" r="8.2" />
        <path d="m6.6 10.2 2.3 2.3 4.6-4.9" />
      </svg>
      <span>{children}</span>
    </li>
  );
}

/** Text on one side, a visual on the other. `reverse` puts the visual first on large screens. */
export function FeatureRow({
  id, title, body, checks, visual, reverse = false, children,
}: { id?: string; title: ReactNode; body: ReactNode; checks?: string[]; visual: ReactNode; reverse?: boolean; children?: ReactNode }) {
  return (
    <div id={id} className="grid scroll-mt-24 items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
      <Reveal className={cx("max-w-[540px]", reverse && "lg:order-2")}>
        <h2 className="text-balance font-display text-[clamp(34px,4.2vw,54px)] font-semibold leading-[1.06] tracking-[-0.032em] text-ink">{title}</h2>
        <p className="body-lg mt-6 text-muted">{body}</p>
        {checks && checks.length > 0 && <ul className="mt-8 space-y-3">{checks.map((c) => <CheckItem key={c}>{c}</CheckItem>)}</ul>}
        {children}
      </Reveal>
      <Reveal index={2} className={cx(reverse && "lg:order-1")}>{visual}</Reveal>
    </div>
  );
}

/** The soft mist stage a product sheet sits on. */
export function Stage({ children, className, tone = "mist" }: { children: ReactNode; className?: string; tone?: "mist" | "paper" }) {
  return (
    <div className={cx("relative flex min-h-[380px] items-center justify-center overflow-hidden rounded-[32px] p-6 sm:min-h-[460px] sm:p-12", tone === "mist" ? "bg-mist" : "bg-paper ring-1 ring-line", className)}>
      {children}
    </div>
  );
}

/** A floating sheet (approval card, settings panel). */
export function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("relative w-full max-w-[400px] rounded-[28px] border border-line bg-paper p-6 shadow-[0_18px_50px_-20px_rgba(11,11,16,0.18)] sm:p-7", className)}>{children}</div>;
}
