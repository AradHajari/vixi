"use client";
import "./work.css"; // also imported by the web layout; the shells have no layout of their own

// /app/work layout: loads the org, then one bar (team name + area tabs) above the page. The main app sidebar stays the
// only sidebar; admin sections get their own list inside the admin page (admin/index.tsx).
import Link from "../../platform/router";
import { usePathname, useRouter } from "../../platform/router";
import { useEffect, type ReactNode } from "react";
import { Skeleton } from "../ui";
import { Glyph } from "./glyphs";
import { BtnLink, EmptyState, ErrorState, ROLE_LABEL, useActiveTabInView, useBindKit } from "./kit";
import { useT } from "../i18n/provider";
import { PendingInvites, useMyInvites } from "./pending-invites";
import { ADMIN_SECTIONS, AREA_PERMS, WorkProvider, canOpenSection, loadOrg, useOrgState, useWork } from "./org";
import { useApp } from "../app/app-root";

const OPEN_PATHS = ["/app/work/onboarding", "/app/work/join"];

export function WorkRoot({ children }: { children: ReactNode }) {
  const t = useT("app.work.root");
  useBindKit();
  const pathname = usePathname() ?? "";
  const s = useOrgState();
  const { client, user } = useApp();
  if (OPEN_PATHS.some((p) => pathname.startsWith(p))) {
    // Onboarding and join read the org store directly; no provider here, so creating/joining an org doesn't remount them.
    return <div className="wk"><div className="wk-main">{children}</div></div>;
  }
  if (s.status === "loading") return <ShellSkeleton />;
  if (!s.cur) {
    return (
      <div className="wk"><div className="wk-main">
        {s.status === "error" ? (
          <div className="page"><ErrorState error={s.error ?? t("loadError")} onRetry={() => void loadOrg(client, user.id, true)} /></div>
        ) : pathname.replace(/\/+$/, "") === "/app/work" ? <NoOrg /> : <ToLanding />}
      </div></div>
    );
  }
  return <WorkProvider cur={s.cur}><WorkShell>{children}</WorkShell></WorkProvider>;
}

/** Without a workspace every area is the same landing, so a deep link (/app/work/spaces, …) goes to the one landing instead of repeating it. */
function ToLanding() {
  const router = useRouter();
  useEffect(() => { router.replace("/app/work"); }, [router]);
  return <div className="page" aria-busy="true"><Skeleton className="h-8 w-56" /></div>;
}

function NoOrg() {
  const t = useT("app.work.root.noOrg");
  const invites = useMyInvites();
  const invited = !!invites?.length;
  return (
    <div className="wk-scroll">
      <div className="page vx-route" data-testid="work-cta">
        {/* Invites for this account come first: joining is one tap, no email link needed. */}
        <PendingInvites />
        <header className="page-head">
          <div className="page-head-text">
            <p className="mb-2 text-xs font-medium text-faint-text">{t("eyebrow")}</p>
            <h1 className="page-title">{t("title")}</h1>
            <p className="page-lead">{t("lede")}</p>
          </div>
        </header>
        <BtnLink href="/app/work/onboarding" kind={invited ? "secondary" : "primary"} icon="plus">{t("create")}</BtnLink>
        <ul className="vx-stagger mt-8 grid gap-3 sm:grid-cols-3">
          {[["ask", "cited"], ["bot", "teammates"], ["shieldCheck", "control"]].map(([icon, k]) => (
            <li key={k} className="card p-4">
              <span className="tile"><Glyph name={icon!} /></span>
              <p className="mt-3 text-sm font-medium">{t(`points.${k}.title`)}</p>
              <p className="mt-1 text-fs-13 text-muted">{t(`points.${k}.body`)}</p>
            </li>
          ))}
        </ul>
        {!invited && <p className="mt-6 text-fs-13 text-muted">{t("invite")}</p>}
      </div>
    </div>
  );
}

function ShellSkeleton() {
  const t = useT("app.work.root");
  return (
    <div className="wk" aria-busy="true" aria-label={t("loadingOrg")}>
      <div className="wk-top">
        <div className="wk-org"><Skeleton className="size-6 rounded-md" /><Skeleton className="h-3.5 w-24" /></div>
        <div className="flex gap-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-8 w-20" />)}</div>
      </div>
      <div className="wk-main">
        <div className="page page-wide"><Skeleton className="h-8 w-56" /><Skeleton className="mt-3 h-4 w-80 max-w-full" /></div>
      </div>
    </div>
  );
}

interface NavItem { href: string; key: string; count?: number | null; exact?: boolean }

function WorkShell({ children }: { children: ReactNode }) {
  const t = useT("app.work.root");
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const { cur, can, pendingApprovals } = useWork();
  const tabsRef = useActiveTabInView(pathname);
  const areas: NavItem[] = [
    { href: "/app/work", key: "home", exact: true },
    { href: "/app/work/ask", key: "ask" },
    { href: "/app/work/spaces", key: "spaces" },
    { href: "/app/work/teammates", key: "teammates" },
    { href: "/app/work/workflows", key: "workflows" },
    { href: "/app/work/approvals", key: "approvals", count: pendingApprovals },
  ].filter((a) => can(...AREA_PERMS[a.key as keyof typeof AREA_PERMS]));
  const admin = can(...AREA_PERMS.admin) ? ADMIN_SECTIONS.filter((s) => canOpenSection(s, can, cur.membership.role)) : [];
  const active = (n: NavItem) => (n.exact ? pathname === n.href : pathname === n.href || pathname.startsWith(`${n.href}/`));
  const adminActive = pathname.startsWith("/app/work/admin");
  const tabs: NavItem[] = [...areas, ...(admin.length ? [{ href: `/app/work/admin/${admin[0]!.id}`, key: "admin" }] : [])];
  // Pages behind the nav are guarded too: a viewer who opens /app/work/teammates by URL gets "no access", and Work home
  // (personal Vixi work) sends them to Ask, their whole product.
  const area = (/^\/app\/work\/?([^/]*)/.exec(pathname)?.[1] || "home") as keyof typeof AREA_PERMS | string;
  const guarded = area in AREA_PERMS && area !== "admin" ? AREA_PERMS[area as keyof typeof AREA_PERMS] : null;
  const blocked = !!guarded && !can(...guarded);
  const toAsk = blocked && area === "home" && can(...AREA_PERMS.ask);
  useEffect(() => { if (toAsk) router.replace("/app/work/ask"); }, [toAsk, router]);
  const role = ROLE_LABEL[cur.membership.role] ?? cur.membership.role;
  return (
    <div className="wk">
      <div className="wk-top" data-testid="work-nav">
        <div className="wk-org" title={`${role} · ${cur.org.plan[0]!.toUpperCase()}${cur.org.plan.slice(1)}`}>
          <span className="wk-org-mark" aria-hidden>{cur.org.name.slice(0, 1)}</span>
          <p className="wk-org-name truncate" data-testid="org-name">{cur.org.name}</p>
          <span className="badge md:hidden lg:inline-flex">{role}</span>
        </div>
        <nav ref={tabsRef} aria-label={t("areas")} className="wk-tabs">
          {tabs.map((n) => (
            <Link key={n.href} href={n.href} className="chip" aria-current={(n.key === "admin" ? adminActive : active(n)) ? "page" : undefined}>
              {t(`nav.${n.key}`)}{n.count ? <span className="wk-count" aria-label={t("waiting", { count: n.count })}>{n.count}</span> : null}
            </Link>
          ))}
        </nav>
      </div>
      <div className="wk-main">
        {blocked ? (toAsk ? null : (
          <div className="page"><EmptyState icon="lock" title={t("noAccess.title")}>{t("noAccess.body", { org: cur.org.name })}</EmptyState></div>
        )) : children}
      </div>
    </div>
  );
}
