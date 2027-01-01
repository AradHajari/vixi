import type { ReactNode } from "react";

import { Mascot } from "../../ui/brand/mascot";
import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import { Link } from "../../ui/link";
import { DownloadButton } from "../landing/download-button";
import {
  Chevron,
  Eyebrow,
  LineIcon,
  type LineIconName,
  PillLink,
  PrismGlow,
  Reveal,
} from "../marketing";

/** Vixi in a soft halo, beside or above a page's title. */
function HeroMascot({
  pose,
  size,
  sizes,
  className,
}: {
  pose: MascotPose;
  size: number;
  sizes: string;
  className: string;
}) {
  return (
    <div className={cx("relative flex items-center justify-center", className)}>
      <PrismGlow size="80%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
      <Mascot
        pose={pose}
        size={size}
        sizes={sizes}
        alt=""
        priority
        className="relative h-auto w-full"
      />
    </div>
  );
}

export function PageHero({
  title,
  lead,
  eyebrow,
  pose,
  layout = "center",
  compact = false,
  note,
  children,
}: {
  title: ReactNode;
  lead: ReactNode;
  eyebrow?: ReactNode;
  pose?: MascotPose;
  /** `split` puts the text on the left and Vixi on the right. */
  layout?: "center" | "split";
  /** Leaves a large screen to what follows a centered hero. */
  compact?: boolean;
  /** Shown under the buttons of a centered hero. */
  note?: ReactNode;
  children?: ReactNode;
}) {
  if (layout === "split")
    return (
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-6 pb-16 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-16 lg:pb-24 lg:pt-24">
          <div className="animate-rise">
            {eyebrow && <Eyebrow className="mb-4">{eyebrow}</Eyebrow>}
            <h1 className="display-1 whitespace-pre-line text-balance">{title}</h1>
            <p className="lead mt-6 max-w-[620px]">{lead}</p>
            {children && <div className="mt-9 flex flex-wrap gap-3">{children}</div>}
          </div>
          {pose && (
            <HeroMascot
              pose={pose}
              size={300}
              sizes="(min-width: 1024px) 300px, (min-width: 640px) 220px, 160px"
              className="order-first mx-auto size-[160px] sm:size-[220px] lg:order-none lg:size-[300px]"
            />
          )}
        </div>
      </section>
    );
  return (
    <section className="relative overflow-hidden bg-paper">
      <div
        className={cx(
          "container-text flex flex-col items-center text-center",
          compact ? "pb-10 pt-10 lg:pb-8 lg:pt-7" : "pb-14 pt-14 sm:pt-20 lg:pb-20",
        )}
      >
        {pose && (
          <HeroMascot
            pose={pose}
            size={180}
            sizes="(min-width: 640px) 180px, 150px"
            className="mb-5 size-[150px] sm:size-[180px]"
          />
        )}
        {eyebrow && <Eyebrow className="mb-4">{eyebrow}</Eyebrow>}
        <h1 className="display-1 animate-rise text-balance">{title}</h1>
        <p
          className={cx(
            "lead animate-rise text-balance",
            compact ? "mt-4 lg:text-[20px]" : "mt-6 max-w-[640px]",
          )}
        >
          {lead}
        </p>
        {children && (
          <div
            className={cx(
              "flex flex-wrap items-center justify-center gap-3 animate-rise",
              compact ? "mt-6" : "mt-8",
            )}
          >
            {children}
          </div>
        )}
        {note && (
          <p className="mt-9 max-w-[620px] animate-rise text-pretty text-[16px] leading-relaxed text-muted">
            {note}
          </p>
        )}
      </div>
    </section>
  );
}

/** Text beside a picture on desktop. On phones the text always comes first. */
export function FeatureRow({
  title,
  children,
  visual,
  reverse = false,
}: {
  title: ReactNode;
  children: ReactNode;
  visual: ReactNode;
  reverse?: boolean;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
      <Reveal className={cx("max-w-[520px]", reverse && "lg:order-2")}>
        <h2 className="text-balance font-display text-[clamp(34px,4.2vw,54px)] font-semibold leading-[1.06] tracking-[-0.032em] text-ink">
          {title}
        </h2>
        <div className="body-lg mt-5 space-y-6 text-muted">{children}</div>
      </Reveal>
      <Reveal index={2} className={cx("min-w-0", reverse && "lg:order-1")}>
        {visual}
      </Reveal>
    </div>
  );
}

export function CheckMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={cx("mt-[2px] size-[18px] shrink-0 text-iris", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="10" cy="10" r="8.2" opacity=".35" />
      <path d="m6.4 10.2 2.4 2.3 4.8-5" />
    </svg>
  );
}

export function Checks({ items, className }: { items: readonly string[]; className?: string }) {
  return (
    <ul className={cx("space-y-3", className)}>
      {items.map((item) => (
        <li key={item} className="flex gap-3 text-[16px] leading-[1.45] text-ink">
          <CheckMark />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** A soft stage for a picture of the product. */
export function Stage({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "relative overflow-hidden rounded-[clamp(24px,2.6vw,34px)] bg-mist px-4 py-10 sm:px-10 sm:py-14",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function InfoCard({
  title,
  body,
  index = 0,
  number,
}: {
  title: string;
  body: string;
  index?: number;
  number?: number;
}) {
  return (
    <Reveal
      index={index}
      inner
      className="h-full rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8"
    >
      {number !== undefined && (
        <p
          className="mb-4 font-display text-[15px] font-semibold tabular-nums text-muted"
          aria-hidden
        >
          {String(number).padStart(2, "0")}
        </p>
      )}
      <h3 className="text-balance font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">
        {title}
      </h3>
      <p className="mt-3 text-[16px] leading-relaxed text-muted">{body}</p>
    </Reveal>
  );
}

/** Numbered steps in a row, each under a hairline. */
export function StepList({
  steps,
  className,
}: {
  steps: ReadonlyArray<{ title: string; body: string }>;
  className?: string;
}) {
  return (
    <ol
      className={cx(
        "grid gap-x-8 gap-y-10 sm:grid-cols-2",
        steps.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-4",
        className,
      )}
    >
      {steps.map((step, i) => (
        <Reveal as="li" key={step.title} index={i} className="border-t border-line pt-6">
          <span
            className="font-display text-[15px] font-semibold tabular-nums text-iris"
            aria-hidden
          >
            {String(i + 1).padStart(2, "0")}
          </span>
          <h3 className="mt-3 text-balance font-display text-[21px] font-semibold leading-tight tracking-[-0.02em] text-ink">
            {step.title}
          </h3>
          <p className="mt-2 text-[16px] leading-relaxed text-muted">{step.body}</p>
        </Reveal>
      ))}
    </ol>
  );
}

export function LinkCard({
  icon,
  title,
  line,
  cta,
  href,
}: {
  icon: LineIconName;
  title: string;
  line: string;
  cta: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="card-lift group flex h-full flex-col rounded-[28px] bg-paper p-6 ring-1 ring-line sm:p-7"
    >
      <LineIcon name={icon} />
      <h3 className="mt-6 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">
        {title}
      </h3>
      <p className="mt-2 text-[16px] leading-snug text-muted">{line}</p>
      <span className="link-more mt-auto pt-5 text-[15px]" aria-hidden>
        <span>{cta}</span>
        <Chevron />
      </span>
    </Link>
  );
}

/** Every main page ends the same way: get Vixi, or read more. */
export function GetVixi({ title, lead }: { title?: string; lead?: string }) {
  const t = useT("pages.cta");
  return (
    <Reveal className="flex flex-col items-center text-center">
      <h2 className="display-2 max-w-[820px]">{title ?? t("title")}</h2>
      <p className="lead mt-5 max-w-[560px] text-balance">{lead ?? t("lead")}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <DownloadButton />
        <PillLink href="/docs/" variant="secondary" size="lg" chevron>
          {t("docs")}
        </PillLink>
      </div>
    </Reveal>
  );
}
