"use client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";
import { GLYPHS, appName, type AppId } from "@vixi/ui/components/marketing/app-glyph";

/**
 * A small rounded-square tile for an integration. `size` = tile px (default 44).
 * `title` overrides the accessible name; pass `decorative` when a visible label sits next to it.
 */
export function AppGlyph({ app, size = 44, className, title, decorative = false }: { app: AppId; size?: number; className?: string; title?: string; decorative?: boolean }) {
  const t = useT();
  const label = title ?? appName(t, app);
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      title={decorative ? undefined : label}
      className={cx("icon-tile relative inline-flex shrink-0 items-center justify-center bg-mist text-ink", className)}
      style={{ width: size, height: size, borderRadius: size * 0.26 }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.52} height={size * 0.52} aria-hidden focusable="false">{GLYPHS[app]}</svg>
    </span>
  );
}
