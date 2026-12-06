// Per-tool accents for Vixi AI for Education (StudyFetch-style soft pastels on our own tokens). The CSS variables live
// in app/globals.css (`--tool-<key>`, `-soft`, `-tint`) with light and dark values; these class strings are spelled
// out in full so Tailwind sees them. Shared by components/learn/* and components/learn/teach/*.

export type ToolKey = "notes" | "cards" | "quiz" | "test" | "plan" | "tutor" | "grade" | "capture";

export interface ToolStyle {
  key: ToolKey;
  label: string;
  /** Glyph name for <LearnGlyph>. */
  glyph: string;
  /** Soft wash: tool cards, active tabs, banners. */
  soft: string;
  /** Stronger tint: the icon tile behind a glyph. */
  tile: string;
  /** Icon / accent text colour. */
  fg: string;
  /** Hairline in the tool colour (focus rings, selected states). */
  ring: string;
  /** Solid fill for small marks (progress bars, dots). */
  fill: string;
}

const make = (key: ToolKey, label: string, glyph: string, c: "notes" | "cards" | "quiz" | "tutor" | "grade" | "capture" | "plan"): ToolStyle => ({
  key, label, glyph, ...CLASSES[c],
});

const CLASSES = {
  notes: { soft: "bg-tool-notes-soft", tile: "bg-tool-notes-tint", fg: "text-tool-notes", ring: "ring-tool-notes/40", fill: "bg-tool-notes" },
  cards: { soft: "bg-tool-cards-soft", tile: "bg-tool-cards-tint", fg: "text-tool-cards", ring: "ring-tool-cards/40", fill: "bg-tool-cards" },
  quiz: { soft: "bg-tool-quiz-soft", tile: "bg-tool-quiz-tint", fg: "text-tool-quiz", ring: "ring-tool-quiz/40", fill: "bg-tool-quiz" },
  tutor: { soft: "bg-tool-tutor-soft", tile: "bg-tool-tutor-tint", fg: "text-tool-tutor", ring: "ring-tool-tutor/40", fill: "bg-tool-tutor" },
  grade: { soft: "bg-tool-grade-soft", tile: "bg-tool-grade-tint", fg: "text-tool-grade", ring: "ring-tool-grade/40", fill: "bg-tool-grade" },
  capture: { soft: "bg-tool-capture-soft", tile: "bg-tool-capture-tint", fg: "text-tool-capture", ring: "ring-tool-capture/40", fill: "bg-tool-capture" },
  plan: { soft: "bg-tool-plan-soft", tile: "bg-tool-plan-tint", fg: "text-tool-plan", ring: "ring-tool-plan/40", fill: "bg-tool-plan" },
} as const;

/** notes lavender · flashcards lemon · quizzes/tests lime · tutor aqua · grading coral · capture sky · plan peach. */
export const TOOLS: Record<ToolKey, ToolStyle> = {
  notes: make("notes", "Notes", "notes", "notes"),
  cards: make("cards", "Flashcards", "cards", "cards"),
  quiz: make("quiz", "Quizzes", "quiz", "quiz"),
  test: make("test", "Tests", "test", "quiz"),
  plan: make("plan", "Plan", "plan", "plan"),
  tutor: make("tutor", "Chat", "tutor", "tutor"),
  grade: make("grade", "Grading", "grade", "grade"),
  capture: make("capture", "Capture", "camera", "capture"),
};

/** Edu link kinds (tavix-quiz: …) → the tool they belong to. */
export function toolOfKind(kind: string): ToolStyle {
  switch (kind) {
    case "deck": return TOOLS.cards;
    case "quiz": return TOOLS.quiz;
    case "test": return TOOLS.test;
    case "notes": return TOOLS.notes;
    case "plan": return TOOLS.plan;
    case "assignment": return TOOLS.grade;
    case "set": return TOOLS.tutor;
    default: return TOOLS.tutor;
  }
}
