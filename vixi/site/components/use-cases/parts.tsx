import Link from "next/link";
import type { ReactNode } from "react";
import { Chevron, PillLink } from "@/components/marketing/section";
import { Icon, type IconName } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";
import { hrefForUseCase, type UseCaseSlug } from "@/lib/use-cases";

/** Related use cases shown at the bottom of each page. */
export const RELATED: Record<UseCaseSlug, UseCaseSlug[]> = {
  coding: ["github", "slack", "devices"],
  email: ["calendar", "memory", "slack"],
  calendar: ["email", "memory", "travel"],
  slack: ["email", "github", "coding"],
  travel: ["calendar", "memory", "shopping"],
  payments: ["shopping", "travel", "memory"],
  github: ["coding", "slack", "email"],
  memory: ["devices", "email", "calendar"],
  devices: ["memory", "coding", "email"],
  shopping: ["travel", "memory", "email"],
};

export function SoonBadge({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cx("inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-[13px] font-medium text-iris-ink dark:text-iris", className)}>{label}</span>
  );
}

/** A use-case card: icon tile, title, one line, "See how ›". The whole card is the link. */
export function UseCaseCard({
  slug, icon, title, short, seeHow, soon, headingLevel = 3,
}: { slug: UseCaseSlug; icon: IconName; title: string; short: string; seeHow: string; soon?: string; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <Link href={hrefForUseCase(slug)} className="card-lift group relative flex h-full flex-col rounded-[28px] bg-paper p-6 ring-1 ring-line hover:bg-cloud sm:p-7">
      <div className="flex items-start justify-between gap-4">
        <span className="icon-tile size-10 rounded-[12px] bg-mist text-ink"><Icon name={icon} className="size-[17px]" /></span>
        {soon && <SoonBadge label={soon} className="mt-1" />}
      </div>
      <H className="mt-6 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{title}</H>
      <p className="mt-2 text-[16px] leading-snug text-muted">{short}</p>
      <span className="link-more mt-auto pt-5 text-[15px]" aria-hidden><span>{seeHow}</span><Chevron /></span>
    </Link>
  );
}

/** Iris check used in step lists. */
export function CheckMark() {
  return (
    <svg viewBox="0 0 20 20" className="mt-[3px] size-[18px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="10" cy="10" r="8.2" opacity=".35" /><path d="m6.4 10.2 2.4 2.3 4.8-5" />
    </svg>
  );
}

/** Closing call to action shared by the index and every detail page. */
export function CtaBand({ title, lead, primary, secondary, children }: {
  title: ReactNode; lead: ReactNode; primary: { href: string; label: string }; secondary?: { href: string; label: string }; children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center text-center">
      {children}
      <h2 className="display-2 max-w-[820px]">{title}</h2>
      <p className="lead mt-5 max-w-[560px]">{lead}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href={primary.href} size="lg">{primary.label}</PillLink>
        {secondary && <PillLink href={secondary.href} variant="secondary" size="lg" chevron>{secondary.label}</PillLink>}
      </div>
    </div>
  );
}
