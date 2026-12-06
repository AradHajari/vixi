import type { CSSProperties, ReactNode } from "react";
import { cx } from "@vixi/ui/lib/cx";
import { toolStyle, type Tool } from "./tool";

/** 24 px line glyphs for the education pages, on the same grid and stroke as the use-case icons. */
export const EDU_GLYPHS = {
  notes: <><path d="M6.5 3.5h8l4 4v13h-12z" /><path d="M14.5 3.5v4h4M9 11.5h6M9 15h6M9 18.5h3.5" /></>,
  cards: <><rect x="3.5" y="7.5" width="13.5" height="11" rx="2.2" /><path d="M7 4.5h11a2.5 2.5 0 0 1 2.5 2.5v8" /></>,
  quiz: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8 12.3 2.6 2.6L16 9.5" /></>,
  tutor: <><path d="M5 18.5l1.2-3.4A7.5 7.5 0 1 1 9 18.1z" /><path d="M10.1 9.7a2 2 0 1 1 2.7 1.9c-.5.2-.8.6-.8 1.1v.3M12 15.1h.01" /></>,
  graph: <><path d="M4 4v16h16" /><path d="M6.5 15c1.6-5 3.2-7.5 4.8-7.5s2.4 6 4.2 6 2.2-2.2 3-4" /></>,
  grade: <><path d="M13.5 3.5h-7v17h6M13.5 3.5l4 4v3.5M13.5 3.5v4h4" /><path d="M9 11.5h4.5M9 15h3" /><path d="m14.5 18 1.8 1.8 3.7-4" /></>,
  capture: <><rect x="6.5" y="2.5" width="11" height="19" rx="2.6" /><path d="M10.5 5h3" /><rect x="9" y="9" width="6" height="6" rx="1" /></>,
  plan: <><rect x="3.5" y="5" width="17" height="15" rx="2.4" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /><path d="m9 14.6 2 2 4-4" /></>,
  match: <><rect x="3.5" y="4" width="7.5" height="7.5" rx="1.8" /><rect x="13" y="12.5" width="7.5" height="7.5" rx="1.8" /><path d="M11 7.8h3.5a2.5 2.5 0 0 1 2.5 2.5v2.2M13 16.2H9.5A2.5 2.5 0 0 1 7 13.7v-2.2" /></>,
  class: <><path d="M2.5 9.5 12 5l9.5 4.5L12 14z" /><path d="M6.5 11.6v4c1.5 1.4 3.4 2.1 5.5 2.1s4-.7 5.5-2.1v-4M21.5 9.5v5" /></>,
  sso: <><rect x="4.5" y="10.5" width="15" height="10" rx="2.4" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2" /></>,
  roster: <><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8" /><circle cx="17" cy="9.5" r="2.4" /><path d="M16 14.4c2.3 0 4 1.5 4.5 4" /></>,
  lms: <><rect x="3.5" y="4.5" width="17" height="12" rx="2" /><path d="M8.5 20.5h7M12 16.5v4M7.5 11l2.5 2.5 6-6" /></>,
  console: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.4" /><path d="M9 4.5v15M12 9h5.5M12 12.5h5.5M12 16h3" /></>,
  policy: <><path d="M12 3.5 5 6.3v5.2c0 4.3 2.9 7.6 7 9 4.1-1.4 7-4.7 7-9V6.3z" /><path d="m9 12 2.2 2.2L15.2 10" /></>,
  guardian: <><path d="M4 7.5 12 13l8-5.5" /><rect x="3.5" y="5.5" width="17" height="13" rx="2.2" /></>,
  data: <><ellipse cx="12" cy="6" rx="7" ry="2.5" /><path d="M5 6v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6" /></>,
  export: <><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M5 17.5v1.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-1.5" /></>,
  rubric: <><rect x="4" y="4" width="16" height="16" rx="2.4" /><path d="M4 9.5h16M4 15h16M10 4v16" /></>,
  inbox: <><path d="M3.5 13.5 6 5.5h12l2.5 8v5h-17z" /><path d="M3.5 13.5h5l1 2h5l1-2h5" /></>,
  lesson: <><rect x="3.5" y="4.5" width="17" height="11" rx="1.8" /><path d="M12 15.5v4M8.5 20h7M7.5 12l3-3 2.5 2 3.5-3.5" /></>,
} satisfies Record<string, ReactNode>;
export type EduGlyph = keyof typeof EDU_GLYPHS;

/** A glyph on a small tile tinted with its tool's pastel (or plain mist without a tool). */
export function GlyphTile({ g, tool, size = 40, className, style }: { g: EduGlyph; tool?: Tool; size?: number; className?: string; style?: CSSProperties }) {
  return (
    <span aria-hidden className={cx("inline-flex shrink-0 items-center justify-center rounded-xl", tool ? "tool-tile" : "bg-mist text-ink", className)} style={{ width: size, height: size, ...(tool ? toolStyle(tool) : {}), ...style }}>
      <svg viewBox="0 0 24 24" style={{ width: size / 2, height: size / 2 }} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{EDU_GLYPHS[g]}</svg>
    </span>
  );
}
