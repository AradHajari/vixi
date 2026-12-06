import type { CSSProperties } from "react";

/** The six study tools and their pastel (components/edu/edu-site.css). */
export type Tool = "notes" | "cards" | "quiz" | "tutor" | "grade" | "capture";

/** `--tint` / `--tone` for a tool, for .tool-tile, .tool-dot, .tool-well, .edu-tab and .edu-deck-card. */
export const toolStyle = (tool: Tool): CSSProperties => ({ ["--tint" as string]: `var(--tint-${tool})`, ["--tone" as string]: `var(--tone-${tool})` });
