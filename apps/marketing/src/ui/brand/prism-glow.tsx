import type { CSSProperties } from "react";
import { cx } from "../cx";

/** Decorative blurred prism-spectrum blob. Position it with className (it is absolute). */
export function PrismGlow({
  className,
  size = 520,
  blur = 64,
  style,
}: {
  className?: string;
  size?: number | string;
  blur?: number;
  style?: CSSProperties;
}) {
  return (
    <div
      aria-hidden
      className={cx("prism-glow absolute -z-0", className)}
      style={{ width: size, height: size, "--glow-blur": `${blur}px`, ...style } as CSSProperties}
    />
  );
}
