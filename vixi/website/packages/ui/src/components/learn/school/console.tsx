"use client";
// Settings → School (/app/settings/school): the school admin console (docs/EDUCATION.md §3.3) for owners and admins of
// an existing school organization (schools are provisioned by sales, there is no self-serve setup). Overview ·
// Classes · Teachers · Students · Policies · LMS · Data.
import Link from "../../../platform/router";
import { useState } from "react";
import type { OrgCurrent, SchoolOverview } from "@hermes/protocol";
import { useOrgState } from "../../work-app/org";
import { useT } from "../../i18n/provider";
import { EmptyState, LearnHeader, LearnPage, LoadState, Tabs, useEdu, useLoad, type TabDef } from "../ui";
import { isSchoolAdmin, schoolTab, type SchoolTab } from "./logic";
import { Overview } from "./overview";
import { ClassesTab, PeopleTab } from "./people";
import { PoliciesTab } from "./policies";
import { DataTab, LmsTab } from "./settings";

const TABS: Array<Omit<TabDef, "label">> = [
  { key: "overview", glyph: "chart" },
  { key: "classes", glyph: "school" },
  { key: "teachers", glyph: "users" },
  { key: "students", glyph: "users" },
  { key: "policies", glyph: "sliders" },
  { key: "lms", glyph: "link" },
  { key: "data", glyph: "download" },
];

export function SchoolConsole() {
  const t = useT("app.learn.school.console");
  const org = useOrgState();
  const back = { href: "/app/settings", label: t("settings") };
  if (org.status === "loading" && !org.cur) return <LearnPage width="wide"><LearnHeader back={back} title={t("school")} /><LoadState error={null} rows={4} /></LearnPage>;
  if (!isSchoolAdmin(org.cur)) {
    return (
      <LearnPage width="narrow" testid="school-denied">
        <LearnHeader back={back} title={t("school")} />
        <EmptyState tool="tutor" glyph="lock" title={t("deniedTitle")}
          action={<Link href="/app/settings" className="btn btn-secondary">{t("backToSettings")}</Link>}>
          {org.cur?.org.kind === "school" ? t("deniedAsk", { school: org.cur.org.name }) : t("deniedOnly")}
        </EmptyState>
      </LearnPage>
    );
  }
  return <Console cur={org.cur!} />;
}

function Console({ cur }: { cur: OrgCurrent }) {
  const t = useT("app.learn.school.console");
  const edu = useEdu();
  const [tab, setTabState] = useState<SchoolTab>("overview");
  const setTab = (k: string) => setTabState(schoolTab(k));
  const ov = useLoad<SchoolOverview>(`school:${cur.org.id}`, () => edu.school());
  const o = ov.data;
  return (
    <LearnPage width="wide" testid="school-console">
      <LearnHeader back={{ href: "/app/settings", label: t("settings") }} className="!mb-5"
        title={<span data-testid="school-name">{o?.org.name ?? cur.org.name}</span>}
        subtitle={o ? t("subtitle", { classes: o.counts.classes, teachers: o.counts.teachers, students: o.counts.students }) : t("loading")} />
      <Tabs label={t("sections")} className="mb-6" tabs={TABS.map((x) => ({ ...x, label: t(`tabs.${x.key}`) }))} value={tab} onChange={setTab} />
      <div role="tabpanel" className="vx-fade" key={tab}>
        {!o ? <LoadState error={ov.error} status={ov.status} onRetry={ov.reload} rows={4} /> : (
          <>
            {tab === "overview" && <Overview o={o} onTab={setTab} />}
            {tab === "classes" && <ClassesTab />}
            {tab === "teachers" && <PeopleTab what="teachers" />}
            {tab === "students" && <PeopleTab what="students" />}
            {tab === "policies" && <PoliciesTab policy={o.policy} onSaved={(policy) => ov.setData({ ...o, policy })} />}
            {tab === "lms" && <LmsTab o={o} onSaved={() => void ov.reload()} />}
            {tab === "data" && <DataTab o={o} onSaved={(policy) => ov.setData({ ...o, policy })} />}
          </>
        )}
      </div>
    </LearnPage>
  );
}
