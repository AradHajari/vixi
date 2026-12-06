/**
 * Audience pages (`/for/<slug>`): one campaign-ready page per kind of person, linked from the header's
 * Features menu and the footer. Copy rule (docs/brand/BRAND.md): feature-first and literal. Each feature says
 * what Vixi connects to, what it does and what you approve. Truthful per BRAND.md "Copy facts".
 *
 * The copy is in messages/<locale>.json under audiences.<slug> (label, navLine, headline, features, faqs, meta…);
 * this file keeps the structure. Read it with audiencePages(t) / getAudience(slug, t) / audienceLinks(t).
 *
 * `scenario`: the live demo on the page. It must not be one the home page plays (components/demos/usage.ts).
 */
import type { AUDIENCE_SLUGS, MascotPose, UseCaseSlug } from "@vixi/ui/lib/brand";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { mergeCopy, perLocale } from "@/lib/use-cases";

export type AudienceSlug = (typeof AUDIENCE_SLUGS)[number];

/** A demo scenario id, `<demo>.<a|b|c>` (components/demos/scenarios/meta.ts). */
export type AudienceScenario = "github.b" | "github.c" | "memory.c" | "ideas.b";

export interface AudienceFeature {
  /** the use case this feature belongs to (its icon and "See how" link) */
  useCase: UseCaseSlug;
  title: string;
  body: string;
  /** something this person would say to Vixi */
  example: string;
}

export interface Audience {
  slug: AudienceSlug;
  /** nav label */
  label: string;
  /** one literal line for the menu */
  navLine: string;
  /** the hero eyebrow, e.g. "Vixi for developers" */
  eyebrow: string;
  pose: MascotPose;
  headline: string;
  subhead: string;
  features: readonly AudienceFeature[];
  scenario: AudienceScenario;
  related: readonly [UseCaseSlug, UseCaseSlug, UseCaseSlug];
  faqs: readonly { q: string; a: string }[];
  meta: { title: string; description: string };
  ogTitle: string;
  ogSubtitle: string;
  /** an optional "coming next" band before the FAQ (Founders → Teams) */
  next?: { title: string; body: string; href: string; cta: string };
}

/** The structure of an audience page; its copy comes from the messages. */
export type AudienceStruct = Pick<Audience, "slug" | "pose" | "scenario" | "related"> & {
  features: readonly Pick<AudienceFeature, "useCase">[];
  next?: { href: string };
};

/** The generic `/for/<slug>` pages (app/[locale]/(site)/for/[audience]). Students, teachers and schools have their own pages (lib/edu.ts). */
export const AUDIENCE_PAGES: readonly AudienceStruct[] = [
  { slug: "developers", pose: "code", features: [{ useCase: "coding" }, { useCase: "memory" }, { useCase: "devices" }, { useCase: "github" }], scenario: "github.c", related: ["coding", "github", "devices"], next: { href: "/enterprise" } },
  { slug: "professionals", pose: "calendar", features: [{ useCase: "calendar" }, { useCase: "memory" }, { useCase: "slack" }, { useCase: "travel" }], scenario: "ideas.b", related: ["calendar", "slack", "memory"], next: { href: "/enterprise" } },
  { slug: "founders", pose: "build", features: [{ useCase: "email" }, { useCase: "shopping" }, { useCase: "coding" }, { useCase: "payments" }], scenario: "github.b", related: ["coding", "shopping", "memory"], next: { href: "/enterprise" } },
  { slug: "families", pose: "heart", features: [{ useCase: "memory" }, { useCase: "calendar" }, { useCase: "devices" }, { useCase: "travel" }], scenario: "memory.c", related: ["memory", "payments", "shopping"] },
];

/** Every generic audience page in `t`'s locale (`t`: a root translator). */
export const audiencePages = perLocale((t: Translator): readonly Audience[] =>
  AUDIENCE_PAGES.map((a) => mergeCopy<Audience>(a, t.raw(`audiences.${a.slug}`))),
);

/** What the nav, the footer and the "Vixi is also for" links need about each audience. */
export type AudienceLink = Pick<Audience, "slug" | "label" | "navLine" | "pose">;

/** Every audience, in menu order: the generic pages, then the education pages (students, teachers, schools; lib/edu.ts). */
export const AUDIENCES: readonly Pick<Audience, "slug" | "pose">[] = [
  ...AUDIENCE_PAGES.map(({ slug, pose }) => ({ slug, pose })),
  { slug: "students", pose: "read" },
  { slug: "teachers", pose: "point" },
  { slug: "schools", pose: "shield" },
];

/** The audience links with their label and menu line in `t`'s locale. */
export function audienceLinks(t: Translator): AudienceLink[] {
  return AUDIENCES.map((a) => ({ ...a, label: t(`audiences.${a.slug}.label`), navLine: t(`audiences.${a.slug}.navLine`) }));
}

export const audienceHref = (slug: AudienceSlug) => `/for/${slug}`;

export function getAudience(slug: string, t: Translator): Audience | undefined {
  return audiencePages(t).find((a) => a.slug === slug);
}
