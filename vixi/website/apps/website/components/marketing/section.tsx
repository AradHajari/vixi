import Link from "@vixi/ui/components/i18n/link";
import type { CSSProperties, ElementType, ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";
import { LearnMoreLabel } from "./reveal";

export type SectionTone = "paper" | "mist" | "ink";

/**
 * A full-bleed page section. `tone`: paper (page bg), mist (alternate), ink (always-dark band; re-scopes the
 * dark tokens via data-theme, so everything inside uses dark colors; data-header-tone tells the site header to go
 * opaque while it sits over the band). `container`: wide 1200 / text 980 / none.
 */
export function Section({
  tone = "paper", id, className, innerClassName, container = "wide", tight = false, as, children, style, "aria-label": ariaLabel, "aria-labelledby": labelledBy,
}: {
  tone?: SectionTone; id?: string; className?: string; innerClassName?: string; container?: "wide" | "text" | "none";
  tight?: boolean; as?: ElementType; children: ReactNode; style?: CSSProperties; "aria-label"?: string; "aria-labelledby"?: string;
}) {
  const Tag = (as ?? "section") as ElementType;
  return (
    <Tag
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      data-theme={tone === "ink" ? "dark" : undefined}
      data-header-tone={tone === "ink" ? "dark" : undefined}
      style={style}
      className={cx(
        "relative scroll-mt-14 overflow-x-clip",
        tone === "mist" ? "bg-mist" : "bg-paper",
        "text-ink",
        tight ? "section-tight" : "section",
        className,
      )}
    >
      {container === "none" ? children : <div className={cx(container === "text" ? "container-text" : "container-wide", innerClassName)}>{children}</div>}
    </Tag>
  );
}

export function Eyebrow({ children, className, as }: { children: ReactNode; className?: string; as?: ElementType }) {
  const Tag = (as ?? "p") as ElementType;
  return <Tag className={cx("eyebrow", className)}>{children}</Tag>;
}

/** Eyebrow + display title + lead. `size` 1 = hero (display-1), 2 = section (display-2, default). */
export function SectionHeading({
  eyebrow, title, lead, align = "center", as, size = 2, className, children,
}: {
  eyebrow?: ReactNode; title: ReactNode; lead?: ReactNode; align?: "center" | "left"; as?: ElementType; size?: 1 | 2;
  className?: string; children?: ReactNode;
}) {
  const H = (as ?? (size === 1 ? "h1" : "h2")) as ElementType;
  return (
    <div className={cx("flex flex-col", align === "center" ? "mx-auto max-w-[860px] items-center text-center" : "max-w-[760px] items-start text-start", className)}>
      {eyebrow && <Eyebrow className="mb-3">{eyebrow}</Eyebrow>}
      <H className={size === 1 ? "display-1" : "display-2"}>{title}</H>
      {lead && <p className={cx("lead", size === 1 ? "mt-6 max-w-[720px]" : "mt-5 max-w-[680px]")}>{lead}</p>}
      {children && <div className={cx("mt-8 flex flex-wrap gap-3", align === "center" && "justify-center")}>{children}</div>}
    </div>
  );
}

export function Chevron({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 8 14" width="0.45em" height="0.8em" aria-hidden className={cx("chev shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 1.5 6.5 7l-5 5.5" />
    </svg>
  );
}

/** Pill button as a link. primary = ink fill, secondary = mist fill, ghost = text only. */
export function PillLink({
  href, children, variant = "primary", size = "md", chevron = false, className, external = false, "aria-label": ariaLabel,
}: {
  href: string; children: ReactNode; variant?: "primary" | "secondary" | "ghost"; size?: "sm" | "md" | "lg"; chevron?: boolean;
  className?: string; external?: boolean; "aria-label"?: string;
}) {
  const cls = cx("btn-pill", `btn-pill-${variant}`, size !== "md" && `btn-pill-${size}`, className);
  const inner = <>{children}{chevron && <Chevron className="ms-0.5" />}</>;
  if (external) return <a href={href} className={cls} target="_blank" rel="noopener noreferrer" aria-label={ariaLabel}>{inner}</a>;
  return <Link href={href} className={cls} aria-label={ariaLabel}>{inner}</Link>;
}

/** "Learn more ›" text link (iris). The default label is localized (marketing.learnMore). */
export function LearnMore({ href, children = <LearnMoreLabel />, className, "aria-label": ariaLabel }: { href: string; children?: ReactNode; className?: string; "aria-label"?: string }) {
  return (
    <Link href={href} className={cx("link-more text-[17px]", className)} aria-label={ariaLabel}>
      <span>{children}</span>
      <Chevron />
    </Link>
  );
}

export { PrismGlow } from "@vixi/ui/components/brand/prism-glow";
