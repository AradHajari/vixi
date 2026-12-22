import type { ReactNode } from "react";

import { cx } from "../../ui/cx";
import { useT } from "../../ui/i18n/provider";
import type { Translator } from "../../ui/i18n/format";

const S = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/**
 * Integration glyphs: original monochrome symbols that suggest a product without copying anyone's
 * trademarked logo, so the product's name should always be visible nearby.
 */
export const GLYPHS = {
  claude: (
    <path
      {...S}
      strokeWidth={2.1}
      d="M12 3.8v16.4M3.8 12h16.4M6.2 6.2l11.6 11.6M17.8 6.2 6.2 17.8"
    />
  ),
  codex: (
    <path
      {...S}
      strokeWidth={2}
      d="M8.6 5.2c-2.2 0-2.6 1-2.6 2.6v1.6c0 1.2-.6 2.1-2 2.6 1.4.5 2 1.4 2 2.6v1.6c0 1.6.4 2.6 2.6 2.6M15.4 5.2c2.2 0 2.6 1 2.6 2.6v1.6c0 1.2.6 2.1 2 2.6-1.4.5-2 1.4-2 2.6v1.6c0 1.6-.4 2.6-2.6 2.6"
    />
  ),
  grok: (
    <path
      {...S}
      strokeWidth={2.1}
      d="M19 5 5 19M9.2 6.2a6.8 6.8 0 0 1 6-.2M18 9.4a6.8 6.8 0 0 1-9 8.6"
    />
  ),
  opencode: (
    <>
      <rect {...S} strokeWidth={2} x="5.5" y="4" width="13" height="16" rx="1.6" />
      <rect x="9.4" y="9.6" width="5.2" height="6.4" rx=".6" fill="currentColor" />
    </>
  ),
  antigravity: <path {...S} strokeWidth={2.1} d="M4.5 18.5C8.4 17 9 6 12 6s3.6 11 7.5 12.5" />,
  kiro: (
    <>
      <path {...S} d="M6.5 19.5V11a5.5 5.5 0 0 1 11 0v8.5l-2.8-2-2.7 2-2.7-2z" />
      <circle cx="10.2" cy="11" r="1.1" fill="currentColor" />
      <circle cx="13.8" cy="11" r="1.1" fill="currentColor" />
    </>
  ),
  pi: <path {...S} strokeWidth={2.1} d="M5 7.2h14M9 7.2v11M15 7.2V16c0 1.6.8 2.4 2.4 2.2" />,
  muse: <path {...S} strokeWidth={2} d="M4.5 17V8.5L12 15l7.5-6.5V17" />,
  fx: (
    <path
      {...S}
      strokeWidth={2}
      d="M11 5.2c-2.6-.6-3.6.7-3.6 3v10.3M5 11h5.2M13 11.5l6 7M19 11.5l-6 7"
    />
  ),
  acp: (
    <>
      <circle {...S} cx="6.2" cy="12" r="2.4" />
      <circle {...S} cx="17.8" cy="6.8" r="2.4" />
      <circle {...S} cx="17.8" cy="17.2" r="2.4" />
      <path {...S} d="m8.4 11 7.2-3.2M8.4 13l7.2 3.2" />
    </>
  ),
  github: (
    <>
      <circle {...S} cx="7" cy="5.8" r="2" />
      <circle {...S} cx="7" cy="18.2" r="2" />
      <circle {...S} cx="17" cy="8.5" r="2" />
      <path {...S} d="M7 7.8v8.4M17 10.5c0 4-5 3.2-9.2 6.2" />
    </>
  ),
  gitlab: <path {...S} d="m12 19.6-8-6.2 2.2-8.2 2.6 5.4h6.4l2.6-5.4 2.2 8.2z" />,
  bitbucket: <path {...S} d="M4 5.5h16L17.8 19H6.2zM9.2 9.8h5.6l-.9 5h-3.8z" />,
  forgejo: (
    <>
      <circle {...S} cx="16.8" cy="5.8" r="2" />
      <circle {...S} cx="16.8" cy="13" r="2" />
      <circle {...S} cx="7.4" cy="18.6" r="2" />
      <path {...S} d="M14.8 5.8h-2.6a4.8 4.8 0 0 0-4.8 4.8v6M14.8 13h-2.4a5 5 0 0 0-4.6 3.2" />
    </>
  ),
  gitea: (
    <>
      <path
        {...S}
        d="M4.5 8h12v5.5a4.5 4.5 0 0 1-4.5 4.5H9a4.5 4.5 0 0 1-4.5-4.5zM16.5 9.8h1.2a2.4 2.4 0 0 1 0 4.8h-1.4"
      />
      <path {...S} d="M8.6 5.2V4M12.4 5.2V4" />
    </>
  ),
  azure: <path {...S} d="M10.2 4.5 4.5 17.4h4.6M13.4 6.4l5.8 13.1H8.6l7.2-2.2-3.8-5" />,
  linear: (
    <>
      <circle {...S} cx="12" cy="12" r="8" />
      <path {...S} d="M6.3 14.6 14.6 6.3M8.4 17.8l9.4-9.4M12.4 19.5l7.1-7.1" />
    </>
  ),
  jira: <path {...S} d="m12 3.8 8.2 8.2-8.2 8.2L3.8 12zM12 9l3 3-3 3-3-3z" />,
  onepassword: (
    <>
      <circle {...S} cx="12" cy="12" r="8" />
      <path {...S} strokeWidth={2.4} d="M12 8.4v7.2" />
    </>
  ),
  mcp: <path {...S} d="M9 3.8v4.4M15 3.8v4.4M6.4 8.2h11.2V12a5.6 5.6 0 0 1-11.2 0zM12 17.6v2.8" />,
  chrome: (
    <>
      <circle {...S} cx="12" cy="12" r="8.2" />
      <circle {...S} cx="12" cy="12" r="3.2" />
      <path {...S} d="M12 8.8h7.4M9.2 13.6 5.5 7.2M14.8 13.6l-3.7 6.5" />
    </>
  ),
  browser: (
    <>
      <circle {...S} cx="12" cy="12" r="8" />
      <path
        {...S}
        d="M4 12h16M12 4c2.3 2.2 3.4 4.9 3.4 8s-1.1 5.8-3.4 8c-2.3-2.2-3.4-4.9-3.4-8S9.7 6.2 12 4z"
      />
    </>
  ),
  terminal: (
    <>
      <rect {...S} x="3.5" y="5" width="17" height="14" rx="2.4" />
      <path {...S} d="m7.5 10 2.6 2.2-2.6 2.2M12.5 15h4" />
    </>
  ),
  computer: (
    <>
      <rect {...S} x="3.5" y="4.5" width="17" height="11.5" rx="2" />
      <path {...S} d="M9 19.5h6M12 16v3.5" />
    </>
  ),
  files: (
    <>
      <path {...S} d="M8 3.8h6.2l4.3 4.3v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-12.3a2 2 0 0 1 2-2z" />
      <path {...S} d="M14 3.8v4.4h4.4M9 13h6M9 16.2h4" />
    </>
  ),
  phone: (
    <>
      <rect {...S} x="6.5" y="3" width="11" height="18" rx="2.6" />
      <path {...S} d="M10.5 18h3" />
    </>
  ),
  simulator: (
    <>
      <rect {...S} x="3.8" y="3.8" width="9.4" height="16.4" rx="2.4" />
      <path {...S} d="M7.4 17.4h2.2M16.4 8.6l3.8 3.4-3.8 3.4" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type AppId = keyof typeof GLYPHS;

/** Product names are the same in every language; the generic ones are translated. */
const BRAND_NAMES: Partial<Record<AppId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok Build",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  kiro: "Kiro",
  pi: "Pi",
  muse: "Muse Code",
  fx: "fx",
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  forgejo: "Forgejo",
  gitea: "Gitea",
  azure: "Azure DevOps",
  linear: "Linear",
  jira: "Jira Cloud",
  onepassword: "1Password",
  chrome: "Chrome",
};

export const appName = (t: Translator, app: AppId): string =>
  BRAND_NAMES[app] ?? t(`marketing.apps.${app}`);

/** A small rounded-square tile. Pass `decorative` when a visible label sits next to it. */
export function AppGlyph({
  app,
  size = 44,
  className,
  decorative = false,
}: {
  app: AppId;
  size?: number;
  className?: string;
  decorative?: boolean;
}) {
  const t = useT();
  const name = appName(t, app);
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      className={cx(
        "icon-tile relative inline-flex shrink-0 items-center justify-center bg-mist text-ink",
        className,
      )}
      style={{ width: size, height: size, borderRadius: size * 0.26 }}
    >
      <svg
        viewBox="0 0 24 24"
        width={size * 0.52}
        height={size * 0.52}
        aria-hidden
        focusable="false"
      >
        {GLYPHS[app]}
      </svg>
    </span>
  );
}
