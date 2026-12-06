import { createContext } from "react";

/** True inside an AI-made card: the chart drops its own frame and draws lower (see live.css .lc-graph). */
export const CompactVisual = createContext(false);
