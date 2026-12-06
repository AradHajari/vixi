/** Brand constants shared by every marketing page. Source of truth: docs/brand/BRAND.md. */

export const BRAND = {
  company: "Vixi AI",
  ai: "Vixi",
  tagline: "Meet Vixi, the AI that gets things done.",
  oneLiner:
    "Vixi is an AI assistant. It works across your apps and devices, remembers what you like and does tasks for you: it runs your coding agents, pays with your approval, books flights, schedules meetings and replies to email.",
  boilerplate:
    "Vixi AI is an AI assistant that works across your apps. Vixi connects to GitHub, Slack, Gmail, Google Calendar, WhatsApp, Telegram, Signal, Spotify and your computer, and does tasks in them for you. For coding, it runs your own Claude Code or Codex: it writes the prompt, reviews the work and sends you the pull request. It remembers your preferences, and you can see, edit and delete every memory. It pays with your approval, books flights, schedules meetings and drafts email. It’s free to start, on the web and Android.",
  wakePhrase: "Hey Vixi",
  beta: "Vixi is in public beta",
} as const;

/** Mascot poses available in /public/brand/mascot/<pose>.webp (768×768, transparent). */
export const MASCOT_POSES = [
  "wave", "hello2", "code", "calendar", "mail", "chat", "travel", "pay", "devices", "memory", "sleep", "celebrate",
  "branch", "shop", "voice", "idea", "shield", "read", "build", "music", "morning", "heart", "peek", "point", "approve",
] as const;
export type MascotPose = (typeof MASCOT_POSES)[number];

export type UseCaseSlug = "coding" | "email" | "calendar" | "slack" | "travel" | "payments" | "github" | "memory" | "devices" | "shopping";

export interface UseCase {
  slug: UseCaseSlug;
  title: string;
  short: string;
  pose: MascotPose;
}

/** Ordered: the order they appear in nav, footer, the /use-cases index and the sitemap. */
export const USE_CASES: readonly UseCase[] = [
  { slug: "coding", title: "Coding", short: "Runs your Claude Code or Codex. Merges the PR you approve.", pose: "code" },
  { slug: "email", title: "Email", short: "Sorts Gmail and drafts replies for your OK.", pose: "mail" },
  { slug: "calendar", title: "Calendar", short: "Finds a time and sends the invites.", pose: "calendar" },
  { slug: "slack", title: "Slack", short: "Sums up threads and posts your replies.", pose: "chat" },
  { slug: "travel", title: "Travel", short: "Searches live fares and books your flight.", pose: "travel" },
  { slug: "payments", title: "Payments", short: "Pays only with your OK, within your limits.", pose: "pay" },
  { slug: "github", title: "GitHub", short: "Labels issues and reviews pull requests.", pose: "branch" },
  { slug: "memory", title: "Memory", short: "Remembers your people and preferences.", pose: "memory" },
  { slug: "devices", title: "All your devices", short: "Web, Android and your computer.", pose: "devices" },
  { slug: "shopping", title: "Shopping", short: "Compares prices and checks out with your OK.", pose: "shop" },
] as const;

export const hrefForUseCase = (slug: UseCaseSlug) => `/use-cases/${slug}`;

/** Audience pages (`/for/<slug>`); their content lives in lib/audiences.ts (which checks it covers this list). */
export const AUDIENCE_SLUGS = ["developers", "professionals", "founders", "families", "students", "teachers", "schools"] as const;

/** Retired Enterprise sub-pages (`/enterprise/<slug>`). They redirect to the matching section of `/enterprise` (next.config.ts). */
export const ENT_SLUGS = ["knowledge", "teammates", "safety", "admin", "workflows", "solutions"] as const;
export type EntSlug = (typeof ENT_SLUGS)[number];
/** Where each retired sub-page lands: a chapter id (or `examples`) on `/enterprise`. */
export const ENT_REDIRECTS: Record<EntSlug, string> = { knowledge: "ask", teammates: "delegate", workflows: "delegate", safety: "safe", admin: "control", solutions: "delegate" };

/** Public marketing routes (sitemap). /app/* and auth callbacks are excluded on purpose. */
export const SITE_ROUTES = [
  "/", "/use-cases", ...USE_CASES.map((u) => hrefForUseCase(u.slug)), ...AUDIENCE_SLUGS.map((a) => `/for/${a}`), "/education", "/integrations", "/security", "/about", "/brand",
  "/enterprise", "/enterprise/security", "/enterprise/self-hosting", "/trust", "/pricing", "/downloads", "/docs",
  "/docs/self-hosting", "/docs/architecture", "/docs/multi-device", "/docs/delegation", "/docs/memory", "/docs/compaction", "/docs/connections", "/docs/benchmarks", "/docs/downloads",
  "/privacy", "/terms", "/delete-account", "/support", "/status", "/signin", "/signup",
] as const;

export function siteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_HERMES_WEB_URL || "https://tavix.dev";
  return raw.replace(/\/+$/, "");
}
