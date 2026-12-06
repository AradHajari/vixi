import Link from "next/link";
import type { CSSProperties, ElementType, ReactNode } from "react";
import { cx } from "@/lib/cx";

export type SectionTone = "paper" | "mist" | "ink";

/**
 * A full-bleed page section. tone: paper (page), mist (alternate) or ink (the always-dark band: it re-scopes the
 * dark tokens with data-theme, and data-header-tone tells the header to darken while over it).
 * container: wide (1200), text (980) or none.
 */
export function Section({
  tone = "paper", id, className, innerClassName, container = "wide", tight = false, as, children, style, ...aria
}: {
  tone?: SectionTone; id?: string; className?: string; innerClassName?: string; container?: "wide" | "text" | "none";
  tight?: boolean; as?: ElementType; children: ReactNode; style?: CSSProperties; "aria-label"?: string; "aria-labelledby"?: string;
}) {
  const Tag = (as ?? "section") as ElementType;
  return (
    <Tag
      id={id}
      {...aria}
      data-theme={tone === "ink" ? "dark" : undefined}
      data-header-tone={tone === "ink" ? "dark" : undefined}
      style={style}
      className={cx(
        "relative overflow-x-clip text-ink",
        tone === "mist" ? "bg-mist" : tone === "ink" ? "lp-band" : "bg-paper",
        tight ? "section-tight" : "section",
        className,
      )}
    >
      {container === "none" ? children : <div className={cx(container === "text" ? "container-text" : "container-wide", innerClassName)}>{children}</div>}
    </Tag>
  );
}

/** Eyebrow + display title + lead (+ optional actions). size 1 = page hero, 2 = section. */
export function SectionHeading({
  eyebrow, title, lead, align = "center", as, size = 2, className, children, id,
}: {
  eyebrow?: ReactNode; title: ReactNode; lead?: ReactNode; align?: "center" | "left"; as?: ElementType; size?: 1 | 2;
  className?: string; children?: ReactNode; id?: string;
}) {
  const H = (as ?? (size === 1 ? "h1" : "h2")) as ElementType;
  return (
    <div className={cx("flex flex-col", align === "center" ? "mx-auto max-w-[860px] items-center text-center" : "max-w-[760px] items-start text-start", className)}>
      {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
      <H id={id} className={size === 1 ? "display-1" : "display-2"}>{title}</H>
      {lead && <p className={cx("lead", size === 1 ? "mt-6 max-w-[720px]" : "mt-5 max-w-[680px]")}>{lead}</p>}
      {children && <div className={cx("mt-8 flex flex-wrap gap-3", align === "center" && "justify-center")}>{children}</div>}
    </div>
  );
}

export function Chevron({ className, dir = "right" }: { className?: string; dir?: "right" | "down" }) {
  return (
    <svg viewBox="0 0 8 14" width="0.45em" height="0.8em" aria-hidden className={cx("chev shrink-0", dir === "down" && "rotate-90", className)} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 1.5 6.5 7l-5 5.5" />
    </svg>
  );
}

const isExternal = (href: string) => /^(https?:|mailto:)/.test(href);

/** Pill button link. primary = ink fill, secondary = mist, ghost = text. External URLs open as plain links. */
export function PillLink({
  href, children, variant = "primary", size = "md", chevron = false, className, newTab = false, "aria-label": ariaLabel,
}: {
  href: string; children: ReactNode; variant?: "primary" | "secondary" | "ghost"; size?: "sm" | "md" | "lg"; chevron?: boolean;
  className?: string; newTab?: boolean; "aria-label"?: string;
}) {
  const cls = cx("btn-pill", `btn-pill-${variant}`, size !== "md" && `btn-pill-${size}`, className);
  const inner = <>{children}{chevron && <Chevron className="ms-0.5" />}</>;
  if (isExternal(href)) {
    return <a href={href} className={cls} aria-label={ariaLabel} {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{inner}</a>;
  }
  return <Link href={href} className={cls} aria-label={ariaLabel}>{inner}</Link>;
}

/**
 * "Learn more ›" in iris. A descriptive label (e.g. "Learn more: Memory") is rendered as screen-reader text rather
 * than aria-label, so the link text itself says where it goes (crawlers and SEO audits read the text, not the label).
 */
export function LearnMore({ href, children, className, "aria-label": ariaLabel }: { href: string; children: ReactNode; className?: string; "aria-label"?: string }) {
  const cls = cx("link-more text-[17px]", className);
  const inner = ariaLabel
    ? <><span aria-hidden>{children}</span><span className="sr-only">{ariaLabel}</span><Chevron /></>
    : <><span>{children}</span><Chevron /></>;
  if (isExternal(href)) return <a href={href} className={cls}>{inner}</a>;
  return <Link href={href} className={cls}>{inner}</Link>;
}

/** Small status pill: live (green dot), beta, soon. */
export function StatusBadge({ status, children, className }: { status: "live" | "beta" | "soon"; children: ReactNode; className?: string }) {
  return (
    <span className={cx(
      "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium leading-[18px]",
      status === "soon" ? "bg-accent-soft text-iris-ink dark:text-iris" : "lp-chip text-ink",
      className,
    )}>
      {status !== "soon" && <span aria-hidden className={cx("size-1.5 rounded-full", status === "live" ? "bg-success" : "bg-warn")} />}
      {children}
    </span>
  );
}
