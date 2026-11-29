"use client";
// A feature the org's plan doesn't include yet (SSO + SCIM, audit export: Business and up). Instead of a form that can
// only fail on save, a tool card says what it does, which plan has it, and how to get it (plan changes go through
// sales, so "Contact us" opens a mail to them with the org filled in).
import { ORG_FEATURE_PLAN, orgPlanDef, type OrgFeature } from "@hermes/protocol";
import { salesMailto } from "../../lib/sales";
import { Glyph } from "./glyphs";
import { BtnLink, Pill } from "./kit";
import { useWork } from "./org";
import { useT } from "../i18n/provider";

/** The small "Business" pill next to a locked Admin section. */
export function PlanBadge({ feature }: { feature: OrgFeature }) {
  return <Pill className="ms-auto " icon="lock">{orgPlanDef(ORG_FEATURE_PLAN[feature]).name}</Pill>;
}

export function PlanLock({ feature, compact = false }: { feature: Exclude<OrgFeature, "dlp">; compact?: boolean }) {
  const t = useT("app.work.planLock");
  const { cur } = useWork();
  const plan = orgPlanDef(ORG_FEATURE_PLAN[feature]).name;
  const current = orgPlanDef(cur.org.plan).name;
  const subject = t("subject", { plan, org: cur.org.name, count: cur.seats.total });
  return (
    <div className={`card ${compact ? "group-row" : "p-4"} flex-wrap gap-4`} data-testid="plan-lock">
      <span className="tile"><Glyph name="lock" /></span>
      <div className="min-w-0 flex-1 basis-[220px]">
        <p className={compact ? "group-title" : "font-medium"}>{t(`${feature}.title`, { plan })}</p>
        <p className={compact ? "group-detail" : "text-fs-13 text-muted mt-1"}>{t(`${feature}.body`, { plan: current })}</p>
      </div>
      <div className={`flex flex-wrap gap-2 ${compact ? "" : "w-full justify-end"}`}>
        <BtnLink href="/pricing#work" kind="ghost" size="sm">{t("compare")}</BtnLink>
        <a className="btn btn-primary btn-sm" href={salesMailto(subject)}>{t("contact")}</a>
      </div>
    </div>
  );
}
