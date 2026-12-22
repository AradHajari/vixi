import { GITHUB_REPOSITORY_URL, WEB_APP_URL } from "../../lib/site";
import type { MascotPose } from "../../ui/brand/poses";
import type { Translator } from "../../ui/i18n/format";
import type { AppId } from "../marketing";
import type { LineIconName } from "../marketing/line-icon";

export interface NavLink {
  label: string;
  href: string;
  line?: string;
  icon?: LineIconName;
}

export interface NavGroup {
  title: string;
  links: NavLink[];
  /** Large type, for a panel's first column. */
  primary?: boolean;
}

export interface NavPanel {
  id: string;
  label: string;
  /** The page that sums the panel up; also the mobile accordion's last link. */
  overview: { label: string; href: string };
  /** Where a click on the bar's own item goes, when that is not the overview. */
  href?: string;
  groups: NavGroup[];
  apps?: { groups: Array<{ title: string; href: string; apps: AppId[] }>; note: string };
  feature?: { title: string; href: string; cta: string; pose: MascotPose };
}

export type NavItem = NavPanel | { id: string; label: string; href: string };

export const isPanel = (item: NavItem): item is NavPanel => "groups" in item;

/** The header menu and the phone menu both read this, so they always list the same pages. */
export function buildNav(root: Translator): NavItem[] {
  const t = root.sub("nav");
  const link = (key: string, href: string, icon?: LineIconName): NavLink => ({
    label: t(`${key}.label`),
    line: t(`${key}.line`),
    href,
    ...(icon ? { icon } : {}),
  });
  return [
    {
      id: "features",
      label: t("features.label"),
      href: "/#features",
      overview: { label: t("features.overview"), href: "/use-cases" },
      groups: [
        {
          title: t("features.shared"),
          primary: true,
          links: [
            link("features.memory", "/memory"),
            link("features.chrome", "/chrome"),
            link("features.computer", "/computer"),
            link("features.devices", "/use-cases/devices"),
          ],
        },
        {
          title: t("features.inApp"),
          links: [
            link("features.coding", "/use-cases/coding"),
            link("features.pullRequests", "/use-cases/pull-requests"),
            link("features.handoffs", "/docs/portable-handoffs"),
            link("features.preview", "/docs/browser"),
          ],
        },
      ],
      feature: {
        title: t("features.feature.title"),
        href: "/use-cases/coding",
        cta: t("features.feature.cta"),
        pose: "code",
      },
    },
    {
      id: "integrations",
      label: t("integrations.label"),
      overview: { label: t("integrations.overview"), href: "/integrations" },
      groups: [],
      apps: {
        groups: [
          {
            title: t("integrations.agents"),
            href: "/integrations#agents",
            apps: ["claude", "codex", "opencode", "antigravity"],
          },
          {
            title: t("integrations.code"),
            href: "/integrations#code",
            apps: ["github", "gitlab", "bitbucket", "azure"],
          },
          { title: t("integrations.issues"), href: "/integrations#code", apps: ["linear", "jira"] },
          {
            title: t("integrations.computer"),
            href: "/integrations#computer",
            apps: ["chrome", "computer", "terminal", "simulator"],
          },
          {
            title: t("integrations.tools"),
            href: "/integrations#tools",
            apps: ["mcp", "onepassword"],
          },
        ],
        note: t("integrations.note"),
      },
    },
    {
      id: "security",
      label: t("security.label"),
      overview: { label: t("security.overview"), href: "/security" },
      groups: [
        {
          title: t("security.control"),
          primary: true,
          links: [
            link("security.modes", "/security#modes"),
            link("security.approvals", "/security#approvals"),
            link("security.secrets", "/security#secrets"),
            link("security.data", "/security#data"),
          ],
        },
        {
          title: t("security.policies"),
          links: [
            { label: t("security.privacy"), href: "/privacy-policy" },
            { label: t("security.terms"), href: "/terms-of-service" },
            { label: t("security.report"), href: "/security-policy" },
          ],
        },
      ],
      feature: {
        title: t("security.feature.title"),
        href: "/security#modes",
        cta: t("security.feature.cta"),
        pose: "shield",
      },
    },
    { id: "pricing", label: t("pricing.label"), href: "/pricing" },
    {
      id: "download",
      label: t("download.label"),
      overview: { label: t("download.overview"), href: "/download" },
      groups: [
        {
          title: t("download.group"),
          links: [
            link("download.desktop", "/download#computer"),
            link("download.android", "/download#phone"),
            link("download.web", WEB_APP_URL),
            link("download.cli", "/download#terminal"),
          ],
        },
      ],
    },
    {
      id: "docs",
      label: t("docs.label"),
      overview: { label: t("docs.overview"), href: "/docs/" },
      groups: [
        {
          title: t("docs.group"),
          links: [
            link("docs.install", "/docs/install", "doc"),
            link("docs.agents", "/docs/providers-claude", "terminal"),
            link("docs.remote", "/docs/remote-access", "devices"),
            link("docs.permissions", "/docs/permission-modes", "shield"),
            link("docs.memory", "/docs/memory", "memory"),
            link("docs.github", GITHUB_REPOSITORY_URL, "branch"),
          ],
        },
        {
          title: t("features.shared"),
          links: [
            link("features.memory", "/docs/vixi-memory", "memory"),
            link("features.chrome", "/docs/vixi-chrome", "browser"),
            link("features.computer", "/docs/vixi-computer", "computer"),
          ],
        },
      ],
      feature: {
        title: t("docs.feature.title"),
        href: "/docs/install",
        cta: t("docs.feature.cta"),
        pose: "read",
      },
    },
  ];
}

/** Hash links point into a page someone may already be on, so they never count as current. */
export const isActive = (path: string, href: string): boolean =>
  !href.includes("#") && path === href;
