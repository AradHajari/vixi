"use client";
// /app/work/admin and /app/work/admin/[section]: permission-aware admin sections.
import Link from "../../../platform/router";
import { useParams, useRouter } from "../../../platform/router";
import { useEffect, type ComponentType } from "react";
import { useT } from "../../i18n/provider";
import { Skeleton } from "../../ui";
import { Glyph } from "../glyphs";
import { EmptyState, Head, Page, useActiveTabInView } from "../kit";
import { ADMIN_SECTIONS, type AdminSection, canOpenSection, useWork } from "../org";
import { AnalyticsSection } from "./analytics";
import { AuditSection } from "./audit";
import { BillingSection } from "./billing";
import { DomainsSection } from "./domains";
import { ExposureSection } from "./exposure";
import { GroupsSection } from "./groups";
import { KillSection } from "./kill";
import { MembersSection } from "./members";
import { PoliciesSection } from "./policies";
import { SlackSection } from "./slack";
import { GChatSection, TeamsSection } from "./chat-apps";
import { SsoSection } from "./sso";
import { planLocked } from "../work-data";

const SECTIONS: Record<AdminSection, { component: ComponentType; wide?: boolean }> = {
  members: { component: MembersSection },
  groups: { component: GroupsSection },
  domains: { component: DomainsSection },
  sso: { component: SsoSection },
  slack: { component: SlackSection },
  teams: { component: TeamsSection },
  gchat: { component: GChatSection },
  policies: { component: PoliciesSection },
  audit: { component: AuditSection },
  billing: { component: BillingSection },
  analytics: { component: AnalyticsSection },
  exposure: { component: ExposureSection },
  kill: { component: KillSection },
};

export function AdminIndex() {
  const t = useT("app.work.admin.index");
  const { can, cur } = useWork();
  const router = useRouter();
  const first = ADMIN_SECTIONS.find((s) => canOpenSection(s, can, cur.membership.role));
  useEffect(() => { if (first) router.replace(`/app/work/admin/${first.id}`); }, [first, router]);
  if (!first) return <Page narrow><EmptyState icon="lock" title={t("noAccess.title")}>{t("noAccess.body")}</EmptyState></Page>;
  return <Page><Skeleton className="h-8 w-48" /></Page>;
}

export function AdminPage() {
  const t = useT("app.work.admin.index");
  const o = useT("app.work.org.sections");
  const params = useParams<{ section: string }>();
  const { can, cur } = useWork();
  const id = params?.section as AdminSection;
  const tabsRef = useActiveTabInView(id);
  const def = ADMIN_SECTIONS.find((s) => s.id === id);
  const allowed = ADMIN_SECTIONS.filter((s) => canOpenSection(s, can, cur.membership.role));
  if (!def) return <Page narrow><EmptyState icon="info" title={t("notFound.title")} action={<Link className="btn btn-secondary" href="/app/work">{t("notFound.back")}</Link>}>{t("notFound.body")}</EmptyState></Page>;
  if (!canOpenSection(def, can, cur.membership.role)) return <Page narrow><EmptyState icon="lock" title={t("noAccess.title")}>{t("noSection", { section: o(def.id).toLowerCase() })}</EmptyState></Page>;
  const S = SECTIONS[def.id];
  const C = S.component;
  const locked = (s: (typeof ADMIN_SECTIONS)[number]) => "feature" in s && planLocked(cur.org.plan, s.feature);
  return (
    <Page>
      <div className="wk-admin">
        <nav aria-label={t("sections")} className="wk-admin-nav" data-testid="admin-nav">
          {allowed.map((s) => (
            <Link key={s.id} href={`/app/work/admin/${s.id}`} className="menu-item" aria-current={s.id === def.id ? "page" : undefined}>
              <Glyph name={s.icon} /><span className="min-w-0 flex-1 truncate">{o(s.id)}</span>
              {locked(s) && <><Glyph name="lock" className="!size-3.5 opacity-70" /><span className="sr-only">{t("planLocked")}</span></>}
            </Link>
          ))}
        </nav>
        <div className="min-w-0">
          <nav ref={tabsRef} aria-label={t("sections")} className="wk-tabs wk-admin-tabs -mx-[var(--gutter)] mb-5 px-[var(--gutter)]">
            {allowed.map((s) => (
              <Link key={s.id} href={`/app/work/admin/${s.id}`} className="chip chip-filter" aria-current={s.id === def.id ? "page" : undefined}>
                {o(s.id)}{locked(s) && <><Glyph name="lock" className="!size-3.5 opacity-70" /><span className="sr-only">{t("planLocked")}</span></>}
              </Link>
            ))}
          </nav>
          <Head title={o(def.id)} lede={t(`ledes.${def.id}`)} />
          <C />
        </div>
      </div>
    </Page>
  );
}
