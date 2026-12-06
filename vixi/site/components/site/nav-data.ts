/**
 * The header navigation (desktop flyouts and the mobile sheet) and the footer columns. One source, so every menu
 * lists the same pages. Labels are message keys under common.nav / common.footer; every href must exist (the
 * Playwright link check walks them all).
 */
import type { Pose } from "@/components/brand/mascot";
import type { IconName } from "@/components/marketing/icons";
import { REPO_URL } from "@/lib/site";
import { USE_CASES, hrefForUseCase, type UseCaseSlug } from "@/lib/use-cases";

export type NavLink = { key: string; href: string; icon?: IconName; useCase?: UseCaseSlug; soon?: boolean };
export type NavGroup = { key: string; links: NavLink[]; primary?: boolean };
export type NavPanel = { id: string; key: string; overview: NavLink; groups: NavGroup[]; feature?: { key: string; href: string; pose: Pose } };
export type NavItem = NavPanel | { id: string; key: string; href: string };
export const isPanel = (n: NavItem): n is NavPanel => "groups" in n;

const uc = (slug: UseCaseSlug): NavLink => {
  const u = USE_CASES.find((x) => x.slug === slug)!;
  return { key: `useCase.${slug}`, href: hrefForUseCase(slug), icon: u.icon, useCase: slug, soon: u.status === "soon" };
};

export const NAV: NavItem[] = [
  {
    id: "features",
    key: "features",
    overview: { key: "features.overview", href: "/#features" },
    groups: [
      {
        key: "features.whatVixiDoes",
        primary: true,
        links: [
          { key: "features.tasks", href: "/#demos" },
          { key: "features.apps", href: "/#integrations" },
          { key: "features.memory", href: "/#memory" },
          { key: "features.approvals", href: "/security#approvals" },
        ],
      },
      {
        key: "features.getVixi",
        links: [
          { key: "features.desktop", href: "/downloads#desktop", icon: "laptop" },
          { key: "features.mobile", href: "/downloads#mobile", icon: "phone" },
          { key: "features.web", href: "/downloads#web", icon: "globe" },
          { key: "features.cloud", href: "/pricing", icon: "cloud" },
          { key: "features.selfHost", href: "/docs/self-host", icon: "server" },
        ],
      },
    ],
    feature: { key: "features.feature", href: "/use-cases/coding", pose: "code" },
  },
  {
    id: "use-cases",
    key: "useCases",
    overview: { key: "useCases.overview", href: "/use-cases" },
    groups: [
      { key: "useCases.work", links: (["email", "calendar", "slack", "github", "coding"] as const).map(uc) },
      { key: "useCases.life", links: (["travel", "shopping", "payments"] as const).map(uc) },
      { key: "useCases.vixi", links: (["memory", "devices"] as const).map(uc) },
    ],
  },
  { id: "integrations", key: "integrations", href: "/integrations" },
  { id: "security", key: "security", href: "/security" },
  { id: "docs", key: "docs", href: "/docs" },
  { id: "pricing", key: "pricing", href: "/pricing" },
  { id: "download", key: "download", href: "/downloads" },
];

export type FooterColumn = { key: string; links: NavLink[] };

export const FOOTER: FooterColumn[] = [
  {
    key: "product",
    links: [
      { key: "features", href: "/#features" },
      { key: "useCases", href: "/use-cases" },
      { key: "integrations", href: "/integrations" },
      { key: "pricing", href: "/pricing" },
      { key: "download", href: "/downloads" },
      { key: "webApp", href: "https://app.tavix.dev" },
    ],
  },
  {
    key: "useCases",
    links: [...(["coding", "email", "calendar", "slack", "memory"] as const).map((s) => ({ key: `useCase.${s}`, href: hrefForUseCase(s) })), { key: "allUseCases", href: "/use-cases" }],
  },
  {
    key: "company",
    links: [
      { key: "about", href: "/about" },
      { key: "security", href: "/security" },
      { key: "trust", href: "/trust" },
      { key: "brand", href: "/brand" },
      { key: "status", href: "/status" },
    ],
  },
  {
    key: "openSource",
    links: [
      { key: "docs", href: "/docs" },
      { key: "selfHost", href: "/docs/self-host" },
      { key: "github", href: REPO_URL },
    ],
  },
  {
    key: "help",
    links: [
      { key: "gettingStarted", href: "/docs/getting-started" },
      { key: "help", href: "/help" },
      { key: "privacy", href: "/privacy" },
      { key: "terms", href: "/terms" },
    ],
  },
];
