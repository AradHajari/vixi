"use client";
// A workspace's mark: its emoji on a tile tinted with its colour (md 24 px, lg 44 px); `sm` is the bare glyph for chips,
// menu rows and list headings. No emoji (or `dot`): a dot in its colour.
import type { CSSProperties } from "react";
import { cx } from "../../ui";
import "./ws.css";

export function WorkspaceMark({ emoji, color, size = "md", dot = false, className }: {
  emoji: string | null | undefined; color: string | null | undefined; size?: "sm" | "md" | "lg"; dot?: boolean; className?: string;
}) {
  const style = color ? ({ "--ws-c": color } as CSSProperties) : undefined;
  if (dot || !emoji) return <span aria-hidden className={cx("wks-dot", className)} style={style} />;
  if (size === "sm") return <span aria-hidden className={cx("wks-glyph", className)}>{emoji}</span>;
  return <span aria-hidden className={cx("tile wks-mark", size === "lg" ? "tile-lg" : "tile-sm", className)} style={style}>{emoji}</span>;
}
