"use client";
// "Grade from Google Classroom or Canvas" (composer + menu): provider → course → coursework → Import, through the
// teacher's own LMS login (contract §2.9). The import becomes a personal grading batch; `onImported` opens it.
import Link from "../../../platform/router";
import { useState } from "react";
import type { LmsCourse, LmsProvider, LmsWork, PersonalBatch } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { ErrorBox, Modal, Spinner, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph, LoadState, pill, useEdu, useLoad, useRelDay } from "../ui";
import { providerName } from "./batch-logic";
import { Segmented } from "./kit";

const PROVIDERS: LmsProvider[] = ["classroom", "canvas"];

export function LmsImportPicker({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: (b: PersonalBatch) => void }) {
  const t = useT("app.learn.teach.lms");
  const tc = useT("app.common");
  const relDay = useRelDay();
  const edu = useEdu();
  const [provider, setProvider] = useState<LmsProvider>("classroom");
  const [course, setCourse] = useState<LmsCourse | null>(null);
  const [work, setWork] = useState<LmsWork | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const courses = useLoad<LmsCourse[]>(open ? `lms-courses:${provider}` : null, () => edu.lmsCourses(provider));
  const works = useLoad<LmsWork[]>(open && course ? `lms-work:${provider}:${course.id}` : null, () => edu.lmsWork(provider, course!.id));
  const reset = (p: LmsProvider) => { setProvider(p); setCourse(null); setWork(null); setError(null); };
  const close = () => { reset("classroom"); onClose(); };
  async function importWork() {
    if (!course || !work || busy) return;
    setBusy(true); setError(null);
    try { const b = await edu.lmsImport(provider, { courseId: course.id, workId: work.id }); close(); onImported(b); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  // A picked row: the neutral wash plus an ink check at the end, never a coloured border.
  const row = (on: boolean) => cx("group-row", on && "bg-[var(--hover)]");
  const picked = (on: boolean) => <LearnGlyph name="check" className={cx("size-4 shrink-0 transition-opacity duration-[var(--t-2)]", on ? "opacity-100" : "opacity-0")} />;
  return (
    <Modal open={open} onClose={close} size="lg" title={t("title")}
      description={t("description")}
      footer={<>
        <button type="button" className={pill("ghost")} onClick={close}>{tc("cancel")}</button>
        <button type="button" className={pill("primary")} disabled={!work || busy} onClick={() => void importWork()} data-testid="lms-import">
          {busy && <Spinner className="size-3.5" />}{work ? t("importCount", { count: work.submissionCount }) : t("import")}
        </button>
      </>}>
      <div className="space-y-4" data-testid="lms-picker">
        <Segmented block label={t("whereFrom")} value={provider} onChange={reset} options={PROVIDERS.map((p) => ({ value: p, label: providerName(p), testid: `lms-provider-${p}` }))} />
        <section aria-label={t("course")}>
          <h3 className="section-title !mt-0">{t("course")}</h3>
          {!courses.data ? (
            courses.error ? (
              <ErrorBox onRetry={courses.reload}>{courses.error}{/connect/i.test(courses.error) ? <> · <Link href="/app/connections" className="link">{t("connections")}</Link></> : null}</ErrorBox>
            ) : <LoadState error={null} rows={2} />
          ) : courses.data.length ? (
            <ul className="group [&>li+li]:border-t [&>li+li]:border-border">
              {courses.data.map((c) => (
                <li key={c.id}>
                  <button type="button" className={row(course?.id === c.id)} onClick={() => { setCourse(c); setWork(null); }} aria-pressed={course?.id === c.id} data-testid="lms-course">
                    <span aria-hidden className="tile"><LearnGlyph name="school" /></span>
                    <span className="group-title min-w-0 flex-1 truncate">{c.name}</span>
                    {c.students ? <span className="shrink-0 text-fs-13 text-muted">{t("studentsCount", { count: c.students })}</span> : null}
                    {picked(course?.id === c.id)}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="px-1 text-sm text-muted">{t("noCourses", { provider: providerName(provider) })}</p>}
        </section>
        {course && (
          <section aria-label={t("assignment")} className="vx-rise">
            <h3 className="section-title !mt-0">{t("assignment")}</h3>
            {!works.data ? <LoadState error={works.error} onRetry={works.reload} rows={2} /> : works.data.length ? (
              <ul className="group [&>li+li]:border-t [&>li+li]:border-border">
                {works.data.map((w) => (
                  <li key={w.id}>
                    <button type="button" className={row(work?.id === w.id)} onClick={() => setWork(w)} aria-pressed={work?.id === w.id} data-testid="lms-work">
                      <span aria-hidden className="tile"><LearnGlyph name="grade" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="group-title block truncate">{w.title}</span>
                        <span className="group-detail block">{[t("submissionsCount", { count: w.submissionCount }), w.maxPoints !== null ? t("points", { points: w.maxPoints }) : null, w.dueAt ? t("due", { when: relDay(w.dueAt).toLowerCase() }) : null].filter(Boolean).join(" · ")}</span>
                      </span>
                      {picked(work?.id === w.id)}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="px-1 text-sm text-muted">{t("noAssignments")}</p>}
          </section>
        )}
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Modal>
  );
}
