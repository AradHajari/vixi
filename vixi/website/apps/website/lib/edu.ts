/**
 * Vixi AI for Education: the structure of `/education` (hub), `/for/students`, `/for/teachers` and `/for/schools`.
 * The copy is in messages/<locale>.json under eduSite.<page> (and eduSite.common / fan / faqs, shared); this file keeps
 * what isn't text: which tool tabs and live demos each page shows, the glyphs and pastels, links, and which shared
 * FAQ answers it uses. The page itself: components/edu/edu-landing.tsx.
 *
 * Product plan and claims: docs/EDUCATION.md (product repo) and docs/brand/EDU-RESEARCH.md. Copy rule:
 * docs/brand/BRAND.md (literal, human: say what Vixi actually does).
 *
 * v1 is personal: students and teachers sign up on their own and everything (notes, cards, quizzes, grading) happens in
 * the chat. Classes, rosters, join codes, admin consoles and school-wide policies are a school deployment set up with
 * our team, so /for/schools is a contact page (no signup, no self-serve price) and its CTA is SCHOOL_CONTACT.
 */
import type { EduGlyph } from "@/components/edu/glyphs";
import type { Tool } from "@/components/edu/tool";
import type { EduScenarioId } from "@/components/demos/scenarios/edu-meta";
import type { MascotPose } from "@vixi/ui/lib/brand";
import type { EduRunId } from "@/lib/edu-runs";
import { SALES_EMAIL } from "@vixi/ui/lib/sales";

export const EDU_SLUGS = ["students", "teachers", "schools"] as const;
export type EduSlug = (typeof EDU_SLUGS)[number];
export type EduPageId = EduSlug | "hub";
export const isEduSlug = (s: string): s is EduSlug => (EDU_SLUGS as readonly string[]).includes(s);
export const eduPath = (p: EduPageId) => (p === "hub" ? "/education" : `/for/${p}`);

/** Where a school gets in touch (no lead endpoint exists yet; docs/education/TASKS.md Follow-ups). */
export { SALES_EMAIL };
export const SCHOOL_CONTACT = `mailto:${SALES_EMAIL}?subject=Vixi AI%20for%20schools`;
/** The contact section on /for/schools; pricing and the hub link here. */
export const SCHOOL_CONTACT_PAGE = "/for/schools#contact";

/** The playable demos (components/demos/edu-play), by id. */
export type PlayId = "graph" | "quiz" | "cards" | "match" | "capture" | "plan" | "review" | "lms";
export const PLAY_IDS: readonly PlayId[] = ["graph", "quiz", "cards", "match", "capture", "plan", "review", "lms"];

/** The small product cards fanned in a page's hero. Copy: eduSite.fan.<kind>. */
export type FanKind = "card" | "quiz" | "graph" | "grade" | "capture" | "lms" | "sso" | "policy";
export const FAN_TOOL: Record<FanKind, Tool> = { card: "cards", quiz: "quiz", graph: "tutor", grade: "grade", capture: "capture", lms: "notes", sso: "notes", policy: "tutor" };

/** Shared FAQ answers (eduSite.faqs.<group>.<i>). */
export type FaqRef = `${"integrity" | "privacy" | "devices" | "lms" | "cost"}.${number}`;

export type EduTabStruct = { id: string; tool: Tool; glyph: EduGlyph; play: PlayId };
export type EduFeatureStruct = { glyph: EduGlyph; tool?: Tool };

export type EduStruct = {
  page: EduPageId;
  pose: MascotPose;
  hero: { primary: string; secondary: string; fan: readonly [FanKind, FanKind, FanKind] };
  /** the "watch a real run" slot and the live demo it shows until the recording exists (none on the schools contact page) */
  run?: { id: EduRunId; fallback: { film: EduScenarioId } | { play: PlayId } };
  /** the tool tabs with live demos (none on the schools contact page) */
  tabs: readonly EduTabStruct[];
  /** a grid of everything on the page (#features); copy: eduSite.<page>.features.items, same length */
  features: readonly EduFeatureStruct[];
  faqs: readonly FaqRef[];
  /** the other education pages linked at the bottom */
  cross: readonly EduPageId[];
};

const TAB = {
  graph: { id: "tutor", tool: "tutor", glyph: "graph", play: "graph" },
  quiz: { id: "quizzes", tool: "quiz", glyph: "quiz", play: "quiz" },
  cards: { id: "flashcards", tool: "cards", glyph: "cards", play: "cards" },
  match: { id: "match", tool: "cards", glyph: "match", play: "match" },
  plan: { id: "plan", tool: "notes", glyph: "plan", play: "plan" },
  capture: { id: "camera", tool: "capture", glyph: "capture", play: "capture" },
  review: { id: "grading", tool: "grade", glyph: "grade", play: "review" },
  lms: { id: "lms", tool: "notes", glyph: "lms", play: "lms" },
} as const satisfies Record<string, EduTabStruct>;

export const EDU_STRUCT: Record<EduPageId, EduStruct> = {
  hub: {
    page: "hub", pose: "read",
    hero: { primary: "/signup?for=student", secondary: "/for/schools", fan: ["card", "quiz", "graph"] },
    run: { id: "hub-overview", fallback: { film: "edu.study" } },
    tabs: [TAB.graph, TAB.quiz, TAB.cards, TAB.match, TAB.review, TAB.capture],
    features: [],
    faqs: ["integrity.0", "integrity.1", "privacy.0", "devices.0", "lms.0", "cost.0"],
    cross: ["students", "teachers", "schools"],
  },
  students: {
    page: "students", pose: "read",
    hero: { primary: "/signup?for=student", secondary: "#demo", fan: ["card", "quiz", "graph"] },
    run: { id: "student-study", fallback: { film: "edu.study" } },
    tabs: [TAB.graph, TAB.quiz, TAB.cards, TAB.match, TAB.plan, TAB.capture],
    features: [{ glyph: "notes", tool: "notes" }, { glyph: "cards", tool: "cards" }, { glyph: "quiz", tool: "quiz" }, { glyph: "tutor", tool: "tutor" }, { glyph: "plan", tool: "notes" }, { glyph: "export" }],
    faqs: ["integrity.0", "integrity.2", "privacy.0", "devices.0", "devices.1", "cost.0"],
    cross: ["teachers", "schools"],
  },
  teachers: {
    page: "teachers", pose: "point",
    hero: { primary: "/signup?for=teacher", secondary: "#demo", fan: ["grade", "capture", "lms"] },
    run: { id: "teacher-grading", fallback: { film: "edu.batch" } },
    tabs: [TAB.review, TAB.capture, TAB.lms, TAB.graph],
    features: [{ glyph: "capture", tool: "capture" }, { glyph: "rubric", tool: "grade" }, { glyph: "grade", tool: "grade" }, { glyph: "lms", tool: "notes" }, { glyph: "lesson", tool: "tutor" }, { glyph: "export" }],
    faqs: ["integrity.1", "integrity.3", "lms.0", "lms.1", "privacy.0", "cost.1"],
    cross: ["students", "schools"],
  },
  schools: {
    page: "schools", pose: "shield",
    hero: { primary: SCHOOL_CONTACT, secondary: "#features", fan: ["sso", "policy", "lms"] },
    tabs: [],
    features: [{ glyph: "roster", tool: "notes" }, { glyph: "sso", tool: "notes" }, { glyph: "lms", tool: "quiz" }, { glyph: "console", tool: "tutor" }, { glyph: "policy", tool: "tutor" }, { glyph: "data", tool: "cards" }],
    faqs: ["privacy.0", "privacy.1", "privacy.2", "integrity.3", "lms.0", "cost.2"],
    cross: ["teachers", "students"],
  },
};
