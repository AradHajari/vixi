"use client";
import Link from "@vixi/ui/components/i18n/link";
import { useT } from "@vixi/ui/components/i18n/provider";
import type { ReactNode } from "react";
import { Chevron } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { UseCaseIcon } from "./use-case-icon";
import { hrefForUseCase } from "@vixi/ui/lib/brand";
import { cx } from "@vixi/ui/lib/cx";
import type { UseCaseContent } from "@/lib/use-cases";

/** Small "Live" / "Coming soon" label. */
export function StatusBadge({ status, className }: { status: "live" | "soon"; className?: string }) {
  return <Badge tone={status} className={className} />;
}

/** A use-case card for grids: a line glyph, title, one line, status. The whole card is the link. */
export function UseCaseCard({ uc, className, headingLevel = 3, tone = "mist" }: { uc: UseCaseContent; className?: string; headingLevel?: 2 | 3; tone?: "mist" | "paper" }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const t = useT("useCasePage.card");
  return (
    <Link
      href={hrefForUseCase(uc.slug)}
      className={cx(
        "card-lift group relative flex h-full flex-col rounded-[28px] p-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iris sm:p-7",
        tone === "mist" ? "bg-mist hover:bg-[color-mix(in_oklab,var(--mist)_94%,var(--ink))]" : "bg-paper ring-1 ring-line hover:bg-cloud",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <UseCaseIcon slug={uc.slug} className={tone === "mist" ? "bg-paper" : undefined} />
        {uc.status === "soon" && <StatusBadge status="soon" className="mt-1" />}
      </div>
      <H className="mt-6 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{uc.title}</H>
      <p className="mt-2 text-[16px] leading-snug text-muted">{uc.short}</p>
      <span className="link-more mt-auto pt-5 text-[15px]" aria-hidden>
        <span>{t("seeHow")}</span><Chevron />
      </span>
    </Link>
  );
}

/** Small round icon for list markers. */
export function Mark({ kind }: { kind: "x" | "check" }) {
  return kind === "check" ? (
    <svg viewBox="0 0 20 20" className="mt-[3px] size-[18px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="10" cy="10" r="8.2" opacity=".35" /><path d="m6.4 10.2 2.4 2.3 4.8-5" />
    </svg>
  ) : (
    <svg viewBox="0 0 20 20" className="mt-[3px] size-[18px] shrink-0 text-faint" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      <circle cx="10" cy="10" r="8.2" opacity=".5" /><path d="m7.4 7.4 5.2 5.2M12.6 7.4l-5.2 5.2" />
    </svg>
  );
}

export function ShieldIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cx("size-6 text-iris", className)} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3.5 5 6.3v5.2c0 4.3 2.9 7.6 7 9 4.1-1.4 7-4.7 7-9V6.3z" /><path d="m9 12 2.2 2.2L15.2 10" />
    </svg>
  );
}

/** Final CTA band shared by the use-case pages and the index. */
export function CtaBand({ title, lead, primary, secondary }: { title: ReactNode; lead: ReactNode; primary: { href: string; label: string }; secondary?: { href: string; label: string } }) {
  return (
    <div className="flex flex-col items-center text-center">
      <h2 className="display-2 max-w-[820px]">{title}</h2>
      <p className="lead mt-5 max-w-[560px]">{lead}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link href={primary.href} className="btn-pill btn-pill-primary btn-pill-lg">{primary.label}</Link>
        {secondary && (
          <Link href={secondary.href} className="btn-pill btn-pill-secondary btn-pill-lg">{secondary.label}<Chevron className="ms-0.5" /></Link>
        )}
      </div>
    </div>
  );
}
