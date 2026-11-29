"use client";
// Settings hook: "Vixi AI for Work" row. Your organization, or the CTA to create one (the phone tab bar has no room).
import Link from "../../platform/router";
import { Glyph } from "./glyphs";
import { useOrgState } from "./org";
import { useT } from "../i18n/provider";
import { isSelfHosted } from "../../lib/edition";

export function WorkSettingsCard() {
  const t = useT("app.work.settingsCard");
  const s = useOrgState();
  if (s.status === "loading") return <div className="skel mt-8 h-[52px] rounded-2xl" aria-hidden />;
  // School orgs (sales-provisioned Vixi AI for schools) have Settings → School instead; an account is in one org.
  if (s.cur?.org.kind === "school") return null;
  if (!s.cur && isSelfHosted()) return null; // creating a company is a paid Vixi Cloud plan
  return (
    <section id="work" aria-labelledby="work-h" className="page-section">
      <div className="page-section-head"><h2 id="work-h" className="section-title">{t("title")}</h2></div>
      <div className="group">
        <div className="group-row flex-wrap justify-between gap-y-2">
          <p className="min-w-0 flex-1 basis-[180px] text-muted">
            {s.cur ? t.rich("in", { org: s.cur.org.name, b: (x) => <span className="font-medium text-text">{x}</span> }) : t("cta")}
          </p>
          <Link href={s.cur ? "/app/work" : "/app/work/onboarding"} className="btn btn-secondary btn-sm" data-testid="settings-work-link">
            <Glyph name="briefcase" className="size-4" />{s.cur ? t("open") : t("create")}
          </Link>
        </div>
      </div>
    </section>
  );
}
