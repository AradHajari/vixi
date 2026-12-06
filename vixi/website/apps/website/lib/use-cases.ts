/**
 * Long-form content for each /use-cases/<slug> page. These pages double as campaign landing pages, so each entry
 * stands on its own: what Vixi does, the steps, what you approve, a live demo, and a CTA.
 * Copy rule (docs/brand/BRAND.md): feature-first and literal. Say what Vixi does and how, in plain words.
 * Truthful per BRAND.md "Copy facts": anything not live is labelled as such.
 *
 * The copy lives in messages/<locale>.json under useCases.<slug> (title, short, headline, does, steps, faqs, meta…);
 * this file keeps the structure (status, demo, apps, related). Read it with allUseCases(t) / getUseCase(slug, t).
 */
import type { DemoId } from "@/components/demos";
import type { AppId } from "@/components/marketing";
import { USE_CASES, type MascotPose, type UseCase, type UseCaseSlug } from "@vixi/ui/lib/brand";
import type { Translator } from "@vixi/ui/lib/i18n/format";

export interface UseCaseStep { title: string; body: string }
export interface UseCaseFaq { q: string; a: string }

export interface UseCaseContent {
  slug: UseCaseSlug;
  /** short name, also the hero eyebrow */
  title: string;
  /** one line for cards */
  short: string;
  pose: MascotPose;
  status: "live" | "soon";
  /** hero h1, short */
  headline: string;
  /** states the feature literally: what it connects to, what Vixi does, what you approve */
  subhead: string;
  /** what Vixi does, step by step, in plain verbs */
  does: readonly string[];
  /** what you see, approve or control */
  you: { title: string; items: readonly string[] };
  steps: readonly UseCaseStep[];
  /** copyable prompts, each starts with "Hey Vixi, " */
  prompts: readonly [string, string, string];
  demo: DemoId;
  apps: readonly AppId[];
  safety: { title: string; body: string };
  faqs: readonly [UseCaseFaq, UseCaseFaq, UseCaseFaq];
  /** related use cases shown at the end */
  related: readonly [UseCaseSlug, UseCaseSlug, UseCaseSlug];
  meta: { title: string; description: string };
  /** short subtitle for the 1200×630 share image (fits beside the mascot) */
  ogSubtitle: string;
  /** shorter headline for share cards and the OG image, when `headline` is long */
  ogTitle?: string;
}

type Struct = Pick<UseCaseContent, "status" | "demo" | "apps" | "related">;

const STRUCT: Record<UseCaseSlug, Struct> = {
  coding: { status: "live", demo: "code", apps: ["claude", "codex", "github", "terminal"], related: ["github", "devices", "slack"] },
  email: { status: "live", demo: "email", apps: ["gmail", "google", "calendar", "drive"], related: ["calendar", "slack", "memory"] },
  calendar: { status: "live", demo: "calendar", apps: ["calendar", "google", "gmail"], related: ["email", "travel", "memory"] },
  slack: { status: "live", demo: "slack", apps: ["slack", "calendar", "github"], related: ["email", "github", "calendar"] },
  travel: { status: "live", demo: "travel", apps: ["duffel", "calendar", "gmail", "airbnb"], related: ["payments", "calendar", "memory"] },
  payments: { status: "live", demo: "payments", apps: ["phone", "duffel", "stripe"], related: ["travel", "shopping", "devices"] },
  github: { status: "live", demo: "github", apps: ["github", "claude", "codex", "slack"], related: ["coding", "slack", "devices"] },
  memory: { status: "live", demo: "memory", apps: ["gmail", "calendar", "slack", "whatsapp"], related: ["email", "travel", "devices"] },
  devices: { status: "live", demo: "devices", apps: ["phone", "files", "terminal", "browser"], related: ["memory", "coding", "payments"] },
  shopping: { status: "live", demo: "shopping", apps: ["browser", "stripe", "phone"], related: ["payments", "travel", "memory"] },
};

/**
 * Merges a structural skeleton with its copy from the messages (objects by key, arrays by index), so content
 * modules keep ids, icons and links in code and every string in messages/<locale>.json.
 */
export function mergeCopy<T>(struct: unknown, copy: unknown): T {
  if (Array.isArray(copy)) {
    const s = Array.isArray(struct) ? struct : [];
    return copy.map((c, i) => mergeCopy(s[i], c)) as T;
  }
  if (copy && typeof copy === "object") {
    const s = struct && typeof struct === "object" && !Array.isArray(struct) ? (struct as Record<string, unknown>) : {};
    const out: Record<string, unknown> = { ...s };
    for (const [k, v] of Object.entries(copy)) out[k] = mergeCopy(s[k], v);
    return out as T;
  }
  return (copy ?? struct) as T;
}

/** Memoizes a per-locale build (the copy of a locale never changes at runtime). */
export function perLocale<T>(build: (t: Translator) => T): (t: Translator) => T {
  const cache = new Map<string, T>();
  return (t) => {
    let v = cache.get(t.locale);
    if (v === undefined) { v = build(t); cache.set(t.locale, v); }
    return v;
  };
}

/** Every use case in `t`'s locale (`t`: a root translator), in USE_CASES order. */
export const allUseCases = perLocale((t: Translator): readonly UseCaseContent[] =>
  USE_CASES.map((u) => mergeCopy<UseCaseContent>({ ...u, ...STRUCT[u.slug] }, t.raw(`useCases.${u.slug}`))),
);

export const USE_CASE_SLUGS: readonly UseCaseSlug[] = USE_CASES.map((u) => u.slug);

export function getUseCase(slug: string, t: Translator): UseCaseContent | undefined {
  return allUseCases(t).find((u) => u.slug === slug);
}
