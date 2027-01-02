import type { ReactNode } from "react";

import { GITHUB_REPOSITORY_URL, T3_CODE_REPOSITORY_URL, WEB_APP_URL } from "../../lib/site";
import { Mascot } from "../../ui/brand/mascot";
import { usePagePath, useT } from "../../ui/i18n/provider";
import { withPageI18n } from "../../ui/i18n/page";
import { Link, richLink } from "../../ui/link";
import { SiteLogo } from "./site-logo";

const YEAR = new Date().getFullYear();

type Column = { title: string; links: Array<[label: string, href: string]> };

function useColumns(): Column[] {
  const t = useT("footer");
  return [
    {
      title: t("product"),
      links: [
        [t("features"), "/#features"],
        [t("integrations"), "/integrations"],
        [t("pricing"), "/pricing"],
        [t("download"), "/download"],
        [t("webApp"), WEB_APP_URL],
      ],
    },
    {
      title: t("shared"),
      links: [
        ["Vixi Memory", "/memory"],
        ["Vixi for Chrome", "/chrome"],
        ["Vixi Computer Use", "/computer"],
      ],
    },
    {
      title: t("useCases"),
      links: [
        [t("coding"), "/use-cases/coding"],
        [t("pullRequests"), "/use-cases/pull-requests"],
        [t("devices"), "/use-cases/devices"],
        [t("allUseCases"), "/use-cases"],
      ],
    },
    {
      title: t("docs"),
      links: [
        [t("gettingStarted"), "/docs/install"],
        [t("remoteAccess"), "/docs/remote-access"],
        [t("permissionModes"), "/docs/permission-modes"],
        [t("allDocs"), "/docs/"],
      ],
    },
    {
      title: t("company"),
      links: [
        [t("about"), "/about"],
        [t("security"), "/security"],
        [t("brand"), "/brand"],
        ["GitHub", GITHUB_REPOSITORY_URL],
      ],
    },
    {
      title: t("help"),
      links: [
        [t("support"), "/support"],
        [t("questions"), "/docs/faq"],
        [t("privacy"), "/privacy-policy"],
        [t("terms"), "/terms-of-service"],
      ],
    },
  ];
}

const linkClass =
  "flex min-h-11 items-center transition-colors hover:text-ink hover:underline hover:underline-offset-2";

/** Pages that already close with a mascot; the peeking one would be a second. */
const closesWithMascot = (path: string) =>
  path === "/" || path === "/about" || path.startsWith("/use-cases/");

function Footer({ children }: { children?: ReactNode }) {
  const t = useT("footer");
  const path = usePagePath();
  return (
    <footer
      className="site-footer bg-mist text-[12.5px] leading-[1.45] text-muted"
      data-behind-menu
    >
      <div className="container-wide pt-12 sm:pt-14">
        <div className="border-b border-line pb-6">
          <SiteLogo size={18} />
          <p className="mt-3 max-w-[560px] text-[13px] leading-[1.5]">{t("blurb")}</p>
          <p className="mt-2 max-w-[560px] text-[13px] leading-[1.5]">
            {t.rich("credit", {
              link: richLink(
                T3_CODE_REPOSITORY_URL,
                "underline underline-offset-2 transition-colors hover:text-ink",
              ),
            })}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-9 py-9 sm:grid-cols-3 lg:grid-cols-6">
          {useColumns().map((column) => (
            <div key={column.title}>
              <h2 className="mb-1 text-[12.5px] font-semibold text-ink sm:mb-3">{column.title}</h2>
              <ul>
                {column.links.map(([label, href]) => (
                  <li key={href}>
                    <Link href={href} className={linkClass}>
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="relative flex flex-col gap-1 border-t border-line pb-8 pe-24 pt-5 sm:flex-row sm:items-center sm:gap-6">
          <p>{t("copyright", { year: YEAR })}</p>
          <p className="flex items-center gap-2">
            <span aria-hidden className="inline-block size-1.5 rounded-full bg-[var(--success)]" />
            {t("free")}
          </p>
          {children && <div className="sm:ms-auto">{children}</div>}
          {!closesWithMascot(path) && (
            <Mascot
              pose="peek"
              size={84}
              alt=""
              className="footer-peek pointer-events-none absolute -top-[69px] end-0"
            />
          )}
        </div>
      </div>
    </footer>
  );
}

/** `children` holds the language switcher island. */
export const SiteFooter = withPageI18n(Footer);
