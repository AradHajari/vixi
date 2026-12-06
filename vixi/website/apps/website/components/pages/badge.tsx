"use client";
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";

export type BadgeTone = "live" | "soon" | "pending" | "preview";

/**
 * One status badge for every page (downloads, integrations, use cases, pricing): 22 px tall, fully rounded,
 * 12.5 px medium type. "live" = a green dot, "soon" = iris tint, "pending" / "preview" = neutral outline.
 */
export function Badge({ tone, children, className }: { tone: BadgeTone; children?: ReactNode; className?: string }) {
  const t = useT("common.status");
  // Arad: no "Coming soon" chips anywhere. The default soon badge renders nothing (custom-label badges such as "Early access" stay).
  if (tone === "soon" && children == null) return null;
  const label = children ?? { live: t("live"), soon: t("comingSoon"), pending: t("pending"), preview: t("preview") }[tone];
  return (
    <span
      className={cx(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-medium leading-none tracking-[-0.005em]",
        tone === "soon" && "bg-[var(--accent-soft)] text-accent-strong",
        tone === "live" && "bg-mist text-ink ring-1 ring-inset ring-line",
        (tone === "pending" || tone === "preview") && "bg-paper text-muted ring-1 ring-inset ring-line",
        className,
      )}
    >
      {tone === "live" && <span aria-hidden className="size-1.5 rounded-full bg-[var(--success)]" />}
      {label}
    </span>
  );
}
