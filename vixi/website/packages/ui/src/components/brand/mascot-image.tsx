"use client";
import { useT } from "../i18n/provider";
import type { MascotPose } from "../../lib/brand";
import { cx } from "../../lib/cx";
import { MascotPicture } from "./responsive";

/**
 * Vixi, the mascot. Square transparent AVIF/WebP with srcset (768² original + smaller variants); `size` = rendered width/height in px.
 * Default alt: brandMark.mascot.<pose> (decorative uses pass alt=""). `float` adds the gentle idle float (off under reduced motion). `priority` preloads it (use for hero images only).
 */
export function Mascot({
  pose = "wave", size = 240, float = false, priority = false, alt, className, sizes,
}: {
  pose?: MascotPose; size?: number; float?: boolean; priority?: boolean; alt?: string; className?: string; sizes?: string;
}) {
  const t = useT("brandMark.mascot");
  return (
    <MascotPicture
      pose={pose}
      alt={alt ?? t(pose)}
      width={size}
      height={size}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : undefined}
      decoding="async"
      sizes={sizes}
      draggable={false}
      className={cx("select-none", float && "float", className)}
    />
  );
}
