"use client";
// School classes, teachers and students: search, role changes (enterprise members API) and the under-13 flag.
import { useRef, useState } from "react";
import type { Role, SchoolPerson } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Toggle } from "../../ui";
import { useApp } from "../../app/app-root";
import { useT } from "../../i18n/provider";
import { EmptyState, LoadState, useEdu, useLoad } from "../ui";
import { ClassDot, Pill } from "../teach/kit";
import { Avatar, SearchBox, lastActive } from "./bits";
import { ClassPolicyChips } from "./lock";

export function ClassesTab() {
  const t = useT("app.learn.school.classes");
  const edu = useEdu();
  const list = useLoad("school-classes", () => edu.schoolClasses());
  const [q, setQ] = useState("");
  if (!list.data) return <LoadState error={list.error} status={list.status} onRetry={list.reload} />;
  const rows = list.data.filter((c) => !q || `${c.name} ${c.subject} ${c.teacher?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4" data-testid="school-classes">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchBox value={q} onChange={setQ} placeholder={t("search")} />
        <p className="text-fs-13 text-muted">{t("count", { count: list.data.length })}</p>
      </div>
      {!rows.length ? <EmptyState tool="grade" glyph="school" compact title={list.data.length ? t("noMatch") : t("none")}>{list.data.length ? t("tryAnother") : t("noneHint")}</EmptyState> : (
        <ul className="vx-stagger grid gap-3 md:grid-cols-2">
          {rows.map((c) => (
            <li key={c.id} className="card p-4" data-testid="school-class-row">
              <div className="flex items-center gap-2">
                <ClassDot color={c.color} />
                <p className="min-w-0 flex-1 truncate text-fs-15 font-semibold tracking-[-0.01em]">{c.name}</p>
                {c.lms && <Pill>{c.lms === "classroom" ? "Classroom" : "Canvas"}</Pill>}
              </div>
              <p className="mt-1 truncate text-fs-13 text-muted">{[c.subject, c.gradeLevel && (/^\d+$/.test(c.gradeLevel) ? t("grade", { grade: c.gradeLevel }) : c.gradeLevel), c.section].filter(Boolean).join(" · ") || t("class")}</p>
              <p className="truncate text-fs-13 text-muted">{t("meta", { teacher: c.teacher?.name ?? t("noTeacher"), students: c.students, assignments: c.assignments })}</p>
              <ClassPolicyChips policy={c.policy} locks={c.locks} className="mt-3" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ROLE_KEYS = ["teacher", "school_admin", "student", "owner", "admin"];

export function PeopleTab({ what }: { what: "teachers" | "students" }) {
  const t = useT("app.learn.school.people");
  const ts = useT("app.learn.school");
  const roleLabel = (r: string) => (ROLE_KEYS.includes(r) ? t(`role.${r}`) : r);
  const edu = useEdu();
  const { toast } = useApp();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const list = useLoad(`school-${what}:${query}`, () => edu.schoolPeople(what, query || undefined));
  const [busy, setBusy] = useState<string | null>(null);
  const roles: Role[] = what === "teachers" ? ["teacher", "school_admin"] : ["student", "teacher"];

  const timer = useRef<number | undefined>(undefined);
  function onSearch(v: string) {
    setQ(v);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setQuery(v.trim()), 200);
  }
  async function setRole(p: SchoolPerson, role: Role) {
    setBusy(p.userId);
    try {
      await edu.setSchoolRole(p.userId, role);
      toast(t("roleChanged", { name: p.name, role: ROLE_KEYS.includes(role) ? t(`roleLower.${role}`) : role }), "success");
      if ((what === "teachers") !== (role === "teacher" || role === "school_admin")) list.setData((d) => (d ?? []).filter((x) => x.userId !== p.userId));
      else list.setData((d) => (d ?? []).map((x) => (x.userId === p.userId ? { ...x, role } : x)));
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }
  async function setUnder13(p: SchoolPerson, v: boolean) {
    list.setData((d) => (d ?? []).map((x) => (x.userId === p.userId ? { ...x, under13: v } : x)));
    try { const r = await edu.setUnder13(p.userId, v); list.setData((d) => (d ?? []).map((x) => (x.userId === p.userId ? r : x))); }
    catch (e) { toast(errorMessage(e), "error"); void list.reload(); }
  }

  const rows = list.data;
  return (
    <div className="space-y-4" data-testid={`school-${what}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchBox value={q} onChange={onSearch} placeholder={t(what === "teachers" ? "searchTeachers" : "searchStudents")} testid={`search-${what}`} />
        {rows && <p className="text-fs-13 text-muted">{what === "students" && rows.some((r) => r.under13) ? t("studentsCountUnder13", { count: rows.length, under: rows.filter((r) => r.under13).length }) : t(what === "teachers" ? "teachersCount" : "studentsCount", { count: rows.length })}</p>}
      </div>
      {what === "students" && (
        <div className="banner">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
          <p className="banner-text">{t("coppa")}</p>
        </div>
      )}
      {!rows ? <LoadState error={list.error} status={list.status} onRetry={list.reload} /> : !rows.length ? (
        <EmptyState tool="tutor" glyph="users" compact title={query ? t(what === "teachers" ? "noTeachersMatch" : "noStudentsMatch", { query }) : t(what === "teachers" ? "noTeachers" : "noStudents")}>{query ? t("tryDifferent") : what === "teachers" ? t("inviteTeachers") : t("studentsAppear")}</EmptyState>
      ) : (
        <ul className="group vx-fade">
          {rows.map((p) => (
            <li key={p.userId} className="group-row flex-wrap gap-y-2 sm:flex-nowrap" data-testid="school-person">
              <Avatar name={p.name} />
              <div className="min-w-0 flex-1 basis-40">
                <p className="group-title flex min-w-0 items-center gap-2"><span className="truncate">{p.name}</span>{p.status === "invited" && <Pill>{t("invited")}</Pill>}</p>
                <p className="group-detail truncate">{p.email}</p>
                <p className="truncate text-xs text-faint-text">{t("classesCount", { count: p.classes })} · {lastActive(p.lastActiveAt, ts)}</p>
              </div>
              <div className="ms-11 flex items-center gap-3 max-sm:w-[calc(100%-44px)] max-sm:justify-between sm:ms-0">
                {what === "students" && (
                  <label className="flex items-center gap-2 text-fs-13 text-muted" htmlFor={`u13-${p.userId}`}>
                    <span className={p.under13 ? "font-medium text-text" : undefined}>{t("under13")}</span>
                    <Toggle id={`u13-${p.userId}`} label={t("isUnder13", { name: p.name })} checked={!!p.under13} onChange={(v) => void setUnder13(p, v)} />
                  </label>
                )}
                <select className="select input-sm w-auto" aria-label={t("roleFor", { name: p.name })} value={roles.includes(p.role as Role) ? p.role : ""} disabled={busy === p.userId || p.role === "owner"}
                  onChange={(e) => void setRole(p, e.target.value as Role)} data-testid="role-select">
                  {!roles.includes(p.role as Role) && <option value="">{roleLabel(p.role)}</option>}
                  {roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </select>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
