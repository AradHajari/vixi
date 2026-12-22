import type { CSSProperties, ElementType, ReactNode } from "react";

import { cx } from "../../ui/cx";

/**
 * Rises and fades in when it scrolls into view (`scripts/page-motion.ts` adds `is-in`). Stagger
 * siblings with `index`. `inner` keeps the element's own box painted and reveals only its children,
 * so a large card never reads as an empty block.
 */
export function Reveal({
  children,
  as: Tag = "div",
  index = 0,
  delay = 0,
  className,
  style,
  inner = false,
  id,
}: {
  children: ReactNode;
  as?: ElementType;
  index?: number;
  delay?: number;
  className?: string;
  style?: CSSProperties;
  inner?: boolean;
  id?: string;
}) {
  return (
    <Tag
      id={id}
      className={cx(inner ? "reveal-inner" : "reveal", className)}
      style={{ ...style, "--reveal-delay": `${index * 50 + delay}ms` }}
    >
      {children}
    </Tag>
  );
}
