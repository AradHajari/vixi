import type { Family } from "./data";

/** Kept out of explorer.tsx: a server page can't read plain values from a client module. */
export const FAMILY_NAMES: Record<Family, string> = {
  coding: "Coding", general: "General and tool use", safety: "Safety", longctx: "Long context", web: "Web and shopping",
  research: "Research", cu: "Computer use", memory: "Memory", product: "Our own long-chat test",
};
