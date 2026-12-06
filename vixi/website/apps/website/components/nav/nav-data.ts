/**
 * The site's main navigation: the header's top items and the groups inside each flyout panel (desktop) or
 * accordion (mobile). One source, so both menus always list the same pages. Every href must exist.
 */
import type { AppId } from "@/components/marketing";
import type { GLYPH } from "@/components/work/visuals";
import { INTEGRATIONS } from "@/components/use-cases/integrations-data";
import { AUDIENCES, audienceHref } from "@/lib/audiences";
import { isEduSlug } from "@/lib/edu";
import { hrefForUseCase, type MascotPose, type UseCaseSlug } from "@vixi/ui/lib/brand";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { WORK_PILOT_HREF } from "@/lib/work";
import { REPO_URL } from "@/components/docs/constants";
import { oss } from "@/components/docs/strings";

export type NavLink = {
  label: string;
  href: string;
  /** one literal line under the label */
  line?: string;
  /** use-case line glyph */
  icon?: UseCaseSlug;
  /** line glyph from the Work set (Enterprise panel) */
  glyph?: keyof typeof GLYPH;
  status?: "live" | "beta" | "soon";
  /** small follow-on links shown as chips under this one (e.g. Founders → Slack, GitHub, Teams) */
  sub?: NavLink[];
};

export type NavGroup = { title: string; links: NavLink[]; /** large type for the first column */ primary?: boolean; /** lay the links out in two columns (a single-group panel) */ twoCol?: boolean };

export type AppGroup = { title: string; href: string; apps: AppId[] };

export type NavFeature = { title: string; href: string; cta: string; pose: MascotPose };

export type NavPanel = {
  id: string;
  label: string;
  /** the page that summarizes this panel (also the mobile accordion's first link) */
  overview: { label: string; href: string };
  groups: NavGroup[];
  apps?: { groups: AppGroup[]; note: string };
  feature?: NavFeature;
  /** a quiet row of links under the columns (Enterprise: pricing, pilot, sales) */
  footer?: NavLink[];
  /** desktop only from xl (it would crowd the bar at 1024 px) */
  wide?: boolean;
};

export type NavItem = NavPanel | { id: string; label: string; href: string };

export const isPanel = (n: NavItem): n is NavPanel => "groups" in n;

/**
 * The navigation in the visitor's language. `t` is a root translator (useT() in client components); labels come
 * from messages under `nav.*`, use-case titles from `useCases.<slug>.title`, audience labels from `audiences.<slug>`.
 */
export function buildNav(t: Translator): NavItem[] {
  const n = t.sub("nav");
  const uc = (slug: UseCaseSlug): NavLink => ({ label: t(`useCases.${slug}.title`), href: hrefForUseCase(slug), icon: slug });
  return [
    {
      id: "features",
      label: n("features.label"),
      overview: { label: n("features.overview"), href: "/#features" },
      groups: [
        {
          title: n("features.forYou"),
          primary: true,
          links: [
            ...AUDIENCES.filter((a) => !isEduSlug(a.slug)).map((a) => ({ label: t(`audiences.${a.slug}.label`), href: audienceHref(a.slug), line: t(`audiences.${a.slug}.navLine`) })),
            // Education: one entry; students, teachers and schools are reached from /education.
            { label: n("features.education.label"), href: "/education", line: n("features.education.line") },
            // Vixi AI for Work, the teams and enterprise plans.
            { label: n("features.work.label"), href: "/enterprise", line: n("features.work.line") },
          ],
        },
        {
          title: n("features.whatTutiDoes"),
          links: [
            { label: n("features.apps.label"), href: "/#integrations", line: n("features.apps.line") },
            { label: n("features.tasks.label"), href: "/#demos", line: n("features.tasks.line") },
            { label: n("features.memory.label"), href: "/#memory", line: n("features.memory.line") },
            { label: n("features.approvals.label"), href: "/security#approvals", line: n("features.approvals.line") },
          ],
        },
      ],
      feature: { title: n("features.feature.title"), href: "/use-cases/coding", cta: n("features.feature.cta"), pose: "code" },
    },
    {
      id: "use-cases",
      label: n("useCases.label"),
      overview: { label: n("useCases.overview"), href: "/use-cases" },
      groups: [
        { title: n("useCases.work"), links: (["email", "calendar", "slack", "github", "coding"] as const).map(uc) },
        { title: n("useCases.life"), links: (["travel", "payments", "shopping"] as const).map(uc) },
        { title: n("useCases.tuti"), links: (["memory", "devices"] as const).map(uc) },
      ],
    },
    {
      id: "enterprise",
      label: n("enterprise.label"),
      overview: { label: n("enterprise.overview"), href: "/enterprise" },
      groups: [
        {
          title: n("enterprise.get"),
          primary: true,
          twoCol: true,
          links: ([
            ["home", "/enterprise", "doc"], ["ask", "/enterprise#ask", "search"], ["delegate", "/enterprise#delegate", "user"], ["safe", "/enterprise#safe", "shield"], ["control", "/enterprise#control", "key"], ["comply", "/enterprise#comply", "check"], ["security", "/enterprise/security", "lock"], ["selfhost", "/enterprise/self-hosting", "share"],
          ] as const).map(([id, href, glyph]) => ({ label: n(`enterprise.${id}.label`), href, line: n(`enterprise.${id}.line`), glyph })),
        },
      ],
      feature: { title: n("enterprise.feature.title"), href: "/enterprise#ask", cta: n("enterprise.feature.cta"), pose: "chat" },
      footer: [
        { label: n("enterprise.pricing"), href: "/pricing#work" },
        { label: n("enterprise.pilot"), href: WORK_PILOT_HREF },
        { label: n("enterprise.talk"), href: "/enterprise#contact" },
      ],
    },
    {
      id: "integrations",
      label: n("integrations.label"),
      overview: { label: n("integrations.overview", { count: INTEGRATIONS.length }), href: "/integrations" },
      groups: [],
      apps: {
        groups: [
          { title: n("integrations.email"), href: "/integrations#group-email", apps: ["gmail", "calendar", "drive", "microsoft", "outlook"] },
          { title: n("integrations.chat"), href: "/integrations#group-chat", apps: ["slack", "whatsapp", "telegram", "signal"] },
          { title: n("integrations.code"), href: "/integrations#group-code", apps: ["github", "claude", "codex", "linear", "notion"] },
          { title: n("integrations.computer"), href: "/integrations#group-devices", apps: ["browser", "terminal", "files", "phone"] },
          { title: n("integrations.soon"), href: "/integrations#soon", apps: ["airbnb", "opentable", "uber"] },
        ],
        note: n("integrations.note"),
      },
    },
    {
      id: "security",
      label: n("security.label"),
      overview: { label: n("security.overview"), href: "/security" },
      groups: [
        {
          title: n("security.control"),
          primary: true,
          links: [
            { label: n("security.approvals.label"), href: "/security#approvals", line: n("security.approvals.line") },
            { label: n("security.payments.label"), href: "/security#payments", line: n("security.payments.line") },
            { label: n("security.vault.label"), href: "/security#vault", line: n("security.vault.line") },
            { label: n("security.data.label"), href: "/security#data", line: n("security.data.line") },
          ],
        },
        { title: n("security.policies"), links: [{ label: n("security.privacy"), href: "/privacy" }, { label: n("security.terms"), href: "/terms" }, { label: n("security.status"), href: "/status" }] },
      ],
      feature: { title: n("security.feature.title"), href: "/security", cta: n("security.feature.cta"), pose: "shield" },
    },
    {
      id: "docs",
      label: oss(t, "nav.docs.label"),
      overview: { label: oss(t, "nav.docs.overview"), href: "/docs" },
      groups: [
        {
          title: oss(t, "nav.docs.learnGroup"),
          primary: true,
          links: [
            { label: oss(t, "nav.docs.quickstart"), href: "/docs/quickstart", line: oss(t, "nav.docs.quickstartLine") },
            { label: oss(t, "nav.docs.capabilities"), href: "/docs/what-is-vixi#capabilities", line: oss(t, "nav.docs.capabilitiesLine") },
            { label: oss(t, "nav.docs.howItWorks"), href: "/docs/architecture", line: oss(t, "nav.docs.howItWorksLine") },
          ],
        },
        {
          title: oss(t, "nav.docs.group"),
          links: [
            { label: oss(t, "nav.docs.selfHost"), href: "/docs/self-hosting", line: oss(t, "nav.docs.selfHostLine") },
            { label: oss(t, "nav.docs.benchmarks"), href: "/docs/benchmarks", line: oss(t, "nav.docs.benchmarksLine") },
            { label: oss(t, "nav.docs.github"), href: REPO_URL, line: oss(t, "nav.docs.githubLine") },
          ],
        },
      ],
    },
    { id: "pricing", label: n("pricing.label"), href: "/pricing" },
    {
      id: "download",
      label: n("download.label"),
      wide: true,
      overview: { label: n("download.overview"), href: "/downloads" },
      groups: [
        {
          title: n("download.group"),
          primary: true,
          links: [
            { label: n("download.web.label"), href: "https://app.tavix.dev", line: n("download.web.line"), status: "live" },
            { label: n("download.android.label"), href: "/downloads", line: n("download.android.line"), status: "beta" },
            { label: n("download.iphone.label"), href: "/downloads", line: n("download.iphone.line"), status: "soon" },
            { label: n("download.desktop.label"), href: "/downloads", line: n("download.desktop.line"), status: "soon" },
          ],
        },
      ],
    },
  ];
}

/** Panels open on route change are closed; links matching the current path are marked aria-current. */
export const isActive = (path: string, href: string) => !href.includes("#") && (path === href || path.startsWith(`${href}/`));
