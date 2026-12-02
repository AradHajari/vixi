"use client";
// Grading: "Grade with Vixi" job with live progress, the students × questions grid, grade-by-question review with
// page pins, keyboard shortcuts, dynamic rubric edits, approve, release (+ LMS passback) and CSV export.
import { isSelfHosted } from "../../../lib/edition";
import Link from "../../../platform/router";
import { useSearchParams } from "../../../platform/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HermesApiError } from "@hermes/client";
import { questionLabel, type Adjustment, type AssignmentQuestion, type GradingJob, type ItemAnchor, type QuestionGrade, type RubricItem, type Submission } from "@hermes/protocol";
import { errorMessage } from "../../../lib/hermes";
import { Empty, Modal, Spinner, cx } from "../../ui";
import { useApp } from "../../app/app-root";
import { useT } from "../../i18n/provider";
import type { AssignmentCtx } from "./ctx";
import { blankGrade, cellTone, fmtPoints, fmtScore, gradable, keyAction, nextToReview, questionProgress, releasable, rescoreSubmissions, scoreFor, toggleItem, withAdjustments, withGrade } from "./grading-model";
import { EmptyState, LearnGlyph, LoadState, ProgressBar, useEdu } from "../ui";
import { Pill, Segmented, SubmissionPill, downloadText } from "./kit";
import { PageView, prefetchPages, type Pin } from "./page-view";
import { RichText } from "./rich-text";
import { RubricSetup } from "./rubric-setup";

type Mode = "grid" | "question";

export function GradeView({ ctx: raw }: { ctx: AssignmentCtx }) {
  // Labels are bare ("1", "2a"); qShort adds the localized prefix. Rows cached from before control normalised them
  // may still say "Q1", so they are normalised once here (grid, tabs and toasts all read ctx.a.questions).
  const a = useMemo(() => ({ ...raw.a, questions: raw.a.questions.map((q) => ({ ...q, label: questionLabel(q.label) })) }), [raw.a]);
  const ctx: AssignmentCtx = { ...raw, a };
  const { subs, rubric } = ctx;
  const t = useT("app.learn.teach.grading");
  // A personal batch has no students to release to: its exports and pass back live in the overlay header.
  const personal = !ctx.cls;
  const edu = useEdu();
  const { toast, onEvent } = useApp();
  const params = useSearchParams();
  const focusSub = params.get("sub");
  const [mode, setMode] = useState<Mode>(focusSub ? "question" : "grid");
  const [qid, setQid] = useState<string>(params.get("q") ?? a.questions[0]?.id ?? "");
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [job, setJob] = useState<GradingJob | null>(null);
  /** 403 upgrade_required from the grading plan gate (AI grading is Plus/Pro): shown as a card, not a toast. */
  const [upgrade, setUpgrade] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const rows = useMemo(() => gradable(subs.data ?? []), [subs.data]);
  const progress = useMemo(() => questionProgress(subs.data ?? [], a.questions), [subs.data, a.questions]);
  const waiting = (subs.data ?? []).filter((s) => s.status === "submitted").length;
  const running = job && (job.status === "queued" || job.status === "running");

  // Jump to the student from ?sub= once data is in.
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || !focusSub || !rows.length) return;
    const i = rows.findIndex((s) => s.id === focusSub);
    if (i >= 0) { setIndex(i); setMode("question"); }
    jumped.current = true;
  }, [focusSub, rows]);

  // Live progress: `edu` grading events (and a slow poll in case the socket is down).
  const lastReload = useRef(0);
  const reloadSoon = useCallback(() => {
    const now = Date.now();
    if (now - lastReload.current > 700) { lastReload.current = now; void subs.reload(); }
  }, [subs]);
  const onFrame = useRef<(body: unknown) => void>(() => undefined);
  onFrame.current = (body) => {
    const b = body as { type?: string; jobId?: string; assignmentId?: string; done?: number; total?: number; failed?: number; status?: GradingJob["status"] };
    if (b.type !== "grading" || b.assignmentId !== a.id) return;
    setJob((j) => ({ id: b.jobId!, assignmentId: a.id, status: b.status ?? "running", total: b.total ?? j?.total ?? 0, done: b.done ?? 0, failed: b.failed ?? 0, error: null, startedAt: j?.startedAt ?? null, finishedAt: null, scope: j?.scope ?? {}, createdAt: j?.createdAt ?? new Date().toISOString() }));
    if (b.status === "done" || b.status === "failed") { void subs.reload(); toast(b.status === "done" ? t("finished") : t("stoppedEarly"), b.status === "done" ? "success" : "error"); }
    else reloadSoon();
  };
  useEffect(() => onEvent("edu", (b) => onFrame.current(b)), [onEvent]);
  useEffect(() => {
    if (!running || !job) return;
    let stopped = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const jobId = job.id;
    const schedule = () => { if (!stopped) t = setTimeout(runPoll, 2500); };
    const runPoll = async () => {
      try {
        const j = await edu.gradingJob(jobId);
        if (stopped) return;
        setJob(j);
        if (j.status !== "running" && j.status !== "queued") { stopped = true; void subs.reload(); return; }
      } catch { /* keep the socket's view */ }
      finally { schedule(); }
    };
    schedule();
    return () => { stopped = true; if (t) clearTimeout(t); };
  }, [running, job?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function startGrading() {
    try {
      const j = await edu.grade(a.id);
      if (!j.total) { toast(t("nothingNew")); return; }
      setJob(j);
      subs.setData((list) => (list ?? []).map((s) => (s.status === "submitted" ? { ...s, status: "grading" } : s)));
    } catch (e) {
      if (e instanceof HermesApiError && e.code === "upgrade_required") setUpgrade(e.message);
      else toast(errorMessage(e), "error");
    }
  }
  async function exportCsv() {
    try { downloadText(`${a.title} grades.csv`, await edu.exportText("grades", a.id, "csv"), "text/csv"); } catch (e) { toast(errorMessage(e), "error"); }
  }

  if (!subs.data || !rubric.data) return <LoadState error={subs.error ?? rubric.error} onRetry={() => { void subs.reload(); void rubric.reload(); }} />;
  const reviewedAll = progress.reduce((t, p) => t + p.reviewed, 0), totalCells = progress.reduce((t, p) => t + p.total, 0);
  const releaseReady = releasable(subs.data, null).length;
  // No rubric (or no questions) yet: grading would score 0 everywhere, so it waits for the rubric.
  const noRubric = !a.questions.length || rubric.data.length === 0;
  // One ink button per view: Release while looking at the grid, Approve while grading a question, Save while the rubric is missing.
  const releasePrimary = mode === "grid" && !noRubric;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented label={t("view")} value={mode} onChange={setMode} options={[{ value: "grid", label: t("grid") }, { value: "question", label: t("byQuestion") }]} />
        <span className="me-auto text-fs-13 text-muted" data-testid="review-progress">{totalCells ? t("reviewProgress", { reviewed: reviewedAll, total: totalCells }) : t("nothingHandedIn")}</span>
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>.btn]:flex-1">
          {!personal && <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv}><LearnGlyph name="download" className="size-4" />{t("csv")}</button>}
          <button type="button" className="btn btn-secondary btn-sm" disabled={!!running || !waiting || noRubric} onClick={startGrading} data-testid="grade-with-tuti"
            title={noRubric ? t("addRubricFirst") : waiting ? undefined : t("everyDraft")}><LearnGlyph name="sparkle" className="size-4" />{waiting ? t("gradeWithVixiCount", { count: waiting }) : t("gradeWithVixi")}</button>
          {!personal && <button type="button" className={cx("btn btn-sm", releasePrimary ? "btn-primary" : "btn-secondary")} onClick={() => setReleasing(true)} data-testid="release" disabled={!rows.length}>{selected.size ? t("releaseCount", { count: selected.size }) : releaseReady ? t("releaseCount", { count: releaseReady }) : t("release")}</button>}
        </div>
      </div>
      {upgrade && (
        <div role="status" className="banner vx-rise" data-testid="grading-upgrade">
          <LearnGlyph name="sparkle" />
          <p className="banner-text">{upgrade}</p>
          {!isSelfHosted() && <Link href="/app/billing" className="btn btn-secondary btn-sm">{t("seePlans")}</Link>}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setUpgrade(null)}>{t("notNow")}</button>
        </div>
      )}
      {noRubric && <RubricSetup ctx={ctx} />}
      {job && <JobBar job={job} personal={personal} />}
      {!rows.length ? (
        personal ? (
          <EmptyState tool="grade" title={t("noWork")}>{t("noWorkPersonal")}</EmptyState>
        ) : (
          <EmptyState tool="grade" title={t("noWork")} action={<button type="button" className="btn btn-secondary" onClick={() => ctx.go("submissions")}>{t("goToSubmissions")}</button>}>
            {t("noWorkClass")}
          </EmptyState>
        )
      ) : mode === "grid" ? (
        <div key="grid" className="vx-fade">
          <Grid ctx={ctx} rows={subs.data} questions={a.questions} selected={selected} setSelected={setSelected} pendingJob={!!running}
            onOpen={(i, q) => { setIndex(i); setQid(q); setMode("question"); }} />
        </div>
      ) : (
        <div key="question" className="vx-fade">
          <ByQuestion ctx={ctx} rows={rows} qid={qid} setQid={setQid} index={Math.min(index, rows.length - 1)} setIndex={setIndex} />
        </div>
      )}
      {releasing && !personal && <ReleaseDialog ctx={ctx} selected={selected} onClose={() => setReleasing(false)} onDone={() => { setSelected(new Set()); setReleasing(false); }} />}
    </div>
  );
}

function JobBar({ job, personal }: { job: GradingJob; personal: boolean }) {
  const t = useT("app.learn.teach.grading");
  const done = job.status === "done";
  const label = done ? t("job.done") : job.status === "failed" ? t("job.failed") : t("job.running");
  return (
    <div className="card vx-rise p-4" role="status" aria-live="polite" data-testid="grading-job" data-status={job.status}>
      <div className="flex items-center gap-2.5 text-sm">
        <span className="grid size-4 shrink-0 place-items-center">
          {done ? <LearnGlyph name="check" className="vx-pop size-4 text-success" /> : job.status === "failed" ? <LearnGlyph name="info" className="size-4 text-danger" /> : <Spinner className="size-3.5 text-muted" />}
        </span>
        <span className="min-w-0 flex-1 font-medium">{label}</span>
        <span className="shrink-0 text-fs-13 tabular-nums text-muted">{job.failed ? t("job.progressFailed", { done: job.done, total: job.total, failed: job.failed }) : t("job.progress", { done: job.done, total: job.total })}</span>
      </div>
      <ProgressBar value={job.total ? job.done / job.total : 1} label={label} className="mt-3" />
      {done && <p className="mt-3 text-fs-13 text-muted">{personal ? t("job.draftsPersonal") : t("job.draftsClass")}</p>}
    </div>
  );
}

/** A score cell: a draft by Vixi sits on the neutral wash with an accent dot, a reviewed one is plain with a green dot. */
const TONE_CLS = {
  empty: "text-faint-text",
  pending: "text-faint-text",
  ai: "bg-[var(--hover)] text-text",
  reviewed: "text-text",
} as const;
const TONE_DOT = { empty: null, pending: null, ai: "text-accent", reviewed: "text-success" } as const;

function Grid({ ctx, rows, questions, selected, setSelected, onOpen, pendingJob }: {
  ctx: AssignmentCtx; rows: Submission[]; questions: AssignmentQuestion[]; selected: Set<string>; setSelected: (s: Set<string>) => void;
  onOpen: (index: number, qid: string) => void; pendingJob: boolean;
}) {
  const t = useT("app.learn.teach.grading");
  const gradableRows = gradable(rows);
  const progress = questionProgress(rows, questions);
  const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); setSelected(n); };
  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto overscroll-x-contain">
        <table className="w-full text-sm" data-testid="grade-grid">
          <thead>
            <tr className="border-b border-border text-xs text-faint-text">
              <th className="w-10 py-2.5 ps-4 pe-1"><span className="sr-only">{t("select")}</span></th>
              <th className="sticky start-0 z-10 bg-surface px-2 py-2.5 text-start font-medium">{t("student")}</th>
              {questions.map((q) => <th key={q.id} className="px-2 py-2.5 text-center font-medium">{t("qShort", { label: q.label })}<span className="block font-normal">/{fmtScore(q.points)}</span></th>)}
              <th className="px-3 py-2.5 text-end font-medium">{t("total")}<span className="block font-normal">/{fmtScore(ctx.a.points)}</span></th>
              <th className="py-2.5 ps-3 pe-4 text-start font-medium">{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const gi = gradableRows.indexOf(s);
              return (
                <tr key={s.id} className="border-b border-border" data-testid="grid-row">
                  <td className="py-2 ps-4 pe-1">{gi >= 0 && <input type="checkbox" aria-label={t("selectStudent", { name: s.studentName })} className="block size-4 accent-[var(--fill)]" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />}</td>
                  <td className="sticky start-0 z-10 max-w-[180px] truncate bg-surface px-2 py-2 font-medium max-sm:max-w-[120px]">{s.studentName}</td>
                  {questions.map((q) => {
                    const g = s.grades?.find((x) => x.questionId === q.id);
                    const tone = cellTone(g);
                    const dot = TONE_DOT[tone];
                    return (
                      <td key={q.id} className="px-1 py-1.5 text-center">
                        {gi < 0 ? <span className="text-faint-text">·</span> : (
                          <button type="button" onClick={() => onOpen(gi, q.id)} data-testid="grid-cell" data-tone={tone}
                            aria-label={t("cellAria", { name: s.studentName, label: q.label, tone, score: g?.score === null || !g ? t("notGradedLower") : t("scoreOf", { score: fmtScore(g.score), max: fmtScore(q.points) }) })}
                            className={cx("inline-flex h-9 min-w-14 items-center justify-center gap-1.5 rounded-lg px-2 tabular-nums transition-colors duration-[var(--t-1)] hover:bg-[var(--pressed)]", TONE_CLS[tone], tone === "pending" && pendingJob && "skel")}>
                            {dot && <i aria-hidden className={cx("dot", dot)} />}{g?.score === null || !g ? "–" : fmtScore(g.score)}
                          </button>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 text-end font-medium tabular-nums">{s.total !== null ? fmtScore(s.total) : <span className="text-faint-text">–</span>}</td>
                  <td className="py-2 ps-3 pe-4"><SubmissionPill status={s.status} late={s.late} /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="text-xs text-muted">
              <td /><td className="sticky start-0 bg-surface px-2 py-2.5">{ctx.cls ? t("classAverage") : t("average")}</td>
              {progress.map((p) => <td key={p.questionId} className="px-2 py-2.5 text-center tabular-nums">{p.mean === null ? "–" : fmtScore(p.mean)}</td>)}
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2.5 text-xs text-muted" aria-hidden>
        <span className="flex items-center gap-1.5"><i className="dot text-accent" />{t("legend.draft")}</span>
        <span className="flex items-center gap-1.5"><i className="dot text-success" />{t("legend.reviewed")}</span>
        <span className="flex items-center gap-1.5"><span className="text-faint-text">–</span>{t("legend.notGraded")}</span>
      </div>
    </div>
  );
}

function isField(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** The AI pass is still working on this grade (a blank grade, id "", is not pending: the teacher can grade it by hand). */
const isPending = (g: QuestionGrade) => g.status === "pending" && !!g.id;

/** The pages to show for one question: those matched to it (or unmatched), else every page. */
function pagesFor(sub: Submission, qid: string) {
  const pages = sub.pages.filter((p) => !p.questionIds.length || p.questionIds.includes(qid));
  return pages.length ? pages : sub.pages;
}

function ByQuestion({ ctx, rows, qid, setQid, index, setIndex }: { ctx: AssignmentCtx; rows: Submission[]; qid: string; setQid: (q: string) => void; index: number; setIndex: (i: number) => void }) {
  const { a, subs, rubric } = ctx;
  const t = useT("app.learn.teach.grading");
  const tc = useT("app.common");
  const edu = useEdu();
  const { toast } = useApp();
  const q = a.questions.find((x) => x.id === qid) ?? a.questions[0]!;
  const qi = a.questions.indexOf(q);
  const sub = rows[index]!;
  const grade = sub.grades?.find((g) => g.questionId === q.id) ?? blankGrade(sub, q); // no grade yet: graded by hand
  const items = (rubric.data ?? []).filter((i) => i.questionId === q.id).sort((x, y) => x.ord - y.ord);
  const [activePin, setActivePin] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const progress = questionProgress(subs.data ?? [], a.questions);
  useEffect(() => { setActivePin(null); setPlacing(null); }, [sub.id, q.id]);
  // Warm the next and previous students' pages while the teacher reads this one, so moving on is instant.
  useEffect(() => {
    const near = [rows[index + 1], rows[index - 1]].filter((x): x is Submission => !!x && x.pages.length > 0);
    if (!near.length) return;
    const run = () => { for (const s of near) prefetchPages(edu, pagesFor(s, q.id)); };
    if (typeof requestIdleCallback === "function") { const h = requestIdleCallback(run, { timeout: 1500 }); return () => cancelIdleCallback(h); }
    const h = setTimeout(run, 200);
    return () => clearTimeout(h);
  }, [index, rows, q.id, edu]);

  const patchLocal = useCallback((g: QuestionGrade, total?: number | null) => {
    subs.setData((list) => (list ?? []).map((s) => (s.id !== g.submissionId ? s : (() => {
      const grades = withGrade(s.grades, g); // one grade per question: the first hand grade of a question is added
      // The server's rule (refreshSubmission): the total sums the scored questions; the submission is graded or reviewed once every question has a grade.
      const scored = grades.filter((x) => x.score !== null);
      const t = total !== undefined ? total : scored.length ? Math.round(scored.reduce((n, x) => n + (x.score ?? 0), 0) * 100) / 100 : null;
      const complete = grades.length >= a.questions.length && grades.every((x) => x.status !== "pending");
      const status = s.status === "released" || s.status === "returned" || !complete ? s.status : grades.every((x) => x.status === "approved" || x.status === "edited") ? "reviewed" : "graded";
      return { ...s, grades, total: t, status };
    })())));
  }, [subs, a.questions.length]);

  const save = useCallback(async (next: QuestionGrade, status: "approved" | "edited") => {
    patchLocal({ ...next, status });
    try {
      const patch = { appliedItems: next.appliedItems, adjustments: next.adjustments, anchors: next.anchors ?? [], feedbackMd: next.feedbackMd, status };
      const r = next.id ? await edu.updateQuestionGrade(next.id, patch) : await edu.gradeByHand(next.submissionId, next.questionId, patch);
      const { total, ...g } = r;
      patchLocal({ ...next, ...g }, total);
      return true;
    } catch (e) { toast(errorMessage(e), "error"); void subs.reload(); return false; }
  }, [edu, patchLocal, subs, toast]);

  const move = useCallback((to: number) => { if (to >= 0 && to < rows.length) setIndex(to); }, [rows.length, setIndex]);
  const approve = useCallback(async () => {
    if (isPending(grade)) return;
    if (!(await save(grade, "approved"))) return;
    const n = nextToReview(rows.map((s) => (s.id === sub.id ? { ...s, grades: withGrade(s.grades, { ...grade, status: "approved" as const }) } : s)), q.id, index);
    if (n >= 0) move(n); else toast(t("allReviewed", { label: q.label }), "success");
  }, [grade, save, rows, sub.id, q.id, q.label, index, move, toast, t]);
  const toggle = useCallback((itemId: string) => { if (!isPending(grade)) void save(toggleItem(grade, itemId, rubric.data ?? []), "edited"); }, [grade, save, rubric.data]);
  const regrade = useCallback(async () => {
    if (!grade.id) return; // nothing graded yet: "Grade with Vixi" in the header runs the AI pass
    setBusy("regrade");
    try { const g = await edu.regradeWithAi(grade.id); patchLocal(g); toast(t("tookAnotherLook"), "success"); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }, [grade, edu, patchLocal, toast, t]);
  const switchQuestion = useCallback((delta: 1 | -1) => { const n = a.questions[qi + delta]; if (n) setQid(n.id); }, [a.questions, qi, setQid]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = keyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, inField: isField(e.target) || !!document.querySelector("dialog[open]") }, { itemIds: items.map((i) => i.id), index, count: rows.length });
      if (!act) return;
      e.preventDefault();
      if (act.t === "toggle") toggle(act.itemId);
      else if (act.t === "approve") void approve();
      else if (act.t === "move") move(act.to);
      else if (act.t === "regrade") void regrade();
      else if (act.t === "question") switchQuestion(act.delta);
      else setHelp((h) => !h);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, index, rows.length, toggle, approve, move, regrade, switchQuestion]);

  async function approveAll() {
    const todo = rows.map((s) => s.grades?.find((g) => g.questionId === q.id)).filter((g): g is QuestionGrade => !!g && g.status === "ai");
    if (!todo.length) { toast(t("noDraftsLeft", { label: q.label })); return; }
    setBusy("all");
    let ok = 0;
    for (const g of todo) if (await save(g, "approved")) ok++;
    setBusy(null);
    toast(t("approvedN", { count: ok, label: q.label }), "success");
  }
  async function editItem(item: RubricItem, patch: { label: string; points: number }) {
    const points = item.kind === "deduction" ? -Math.abs(patch.points) : Math.abs(patch.points);
    try {
      const r = await edu.updateRubricItem(item.id, { label: patch.label, points });
      const nextRubric = (rubric.data ?? []).map((i) => (i.id === item.id ? r.item : i));
      rubric.setData(nextRubric);
      subs.setData((list) => rescoreSubmissions(list ?? [], nextRubric).subs);
      toast(r.affected ? t("rescored", { count: r.affected }) : t("itemSaved"), "success");
      setEditing(null);
      void subs.reload();
    } catch (e) { toast(errorMessage(e), "error"); }
  }
  async function addItem(kind: "deduction" | "credit") {
    const all = rubric.data ?? [];
    try {
      const out = await edu.putRubric(a.id, [...all.map(({ id, questionId, label, points, description, kind: k }) => ({ id, questionId, label, points, description, kind: k })), { questionId: q.id, label: kind === "deduction" ? t("newDeduction") : t("newCredit"), points: kind === "deduction" ? -1 : 1, description: "", kind }]);
      rubric.setData(out);
      const added = out.find((i) => !all.some((x) => x.id === i.id));
      if (added) setEditing(added.id);
    } catch (e) { toast(errorMessage(e), "error"); }
  }

  const pins: Pin[] = [];
  grade?.anchors?.forEach((an) => {
    const k = items.findIndex((i) => i.id === an.itemId);
    if (k >= 0) pins.push({ key: `item:${an.itemId}`, label: String(k + 1), box: an.box, tone: "item", title: `${items[k]!.label} (${fmtPoints(items[k]!.points)})` });
  });
  grade?.adjustments.forEach((ad, k) => { if (ad.box) pins.push({ key: `adj:${k}`, label: ad.points >= 0 ? "+" : "±", box: ad.box, tone: "adjust", title: `${ad.reason || t("adjustment")} (${fmtPoints(ad.points)})` }); });
  const shownPages = pagesFor(sub, q.id);
  const regionPage = q.region?.page ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="tablist" aria-label={t("questions")} className="flex min-w-0 flex-1 basis-[240px] flex-wrap gap-2">
          {a.questions.map((x) => {
            const p = progress.find((pp) => pp.questionId === x.id);
            const done = p && p.total && p.reviewed === p.total;
            return (
              <button key={x.id} type="button" role="tab" aria-selected={x.id === q.id} onClick={() => setQid(x.id)} className="chip chip-filter">
                {t("qShort", { label: x.label })}{p ? <span className="tabular-nums opacity-60">{p.reviewed}/{p.total}</span> : null}{done ? <LearnGlyph name="check" className="size-3.5" /> : null}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1 max-sm:w-full">
          <button type="button" className="icon-btn" aria-label={t("prevStudent")} title={t("prevStudent")} disabled={index === 0} onClick={() => move(index - 1)}><LearnGlyph name="back" className="rtl:-scale-x-100" /></button>
          <label htmlFor="student-pick" className="sr-only">{t("student")}</label>
          <select id="student-pick" className="select input-sm w-auto min-w-0 max-w-[220px] max-sm:max-w-none max-sm:flex-1" value={sub.id} onChange={(e) => move(rows.findIndex((s) => s.id === e.target.value))} data-testid="student-pick">
            {rows.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.studentName}</option>)}
          </select>
          <button type="button" className="icon-btn" aria-label={t("nextStudent")} title={t("nextStudent")} disabled={index === rows.length - 1} onClick={() => move(index + 1)}><LearnGlyph name="next" className="rtl:-scale-x-100" /></button>
          <button type="button" className="icon-btn max-md:hidden" aria-label={t("shortcutsAria")} title={t("shortcutsAria")} onClick={() => setHelp(true)}><LearnGlyph name="keyboard" /></button>
        </div>
      </div>

      <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-3">
          <div className="rounded-xl bg-[var(--hover)] px-3.5 py-2.5 text-sm"><span className="me-2 font-semibold">{t("qShort", { label: q.label })}</span><RichText text={q.prompt_md || t("noPrompt")} inline /></div>
          {placing && (
            <div className="banner vx-rise" role="status">
              <LearnGlyph name="pin" />
              <p className="banner-text">{t.rich("placing", { label: items.find((i) => i.id === placing)?.label ?? "", cancel: (c) => <button type="button" className="link" onClick={() => setPlacing(null)}>{c}</button> })}</p>
            </div>
          )}
          {shownPages.length ? shownPages.map((p) => {
            const pageNo = sub.pages.indexOf(p) + 1;
            return (
              <PageView key={p.blob} page={p} index={pageNo - 1} alt={t("pageAlt", { name: sub.studentName, n: pageNo })} fit
                region={regionPage === pageNo ? q.region!.box : null}
                pins={pins.filter((pin) => {
                  const pg = pin.key.startsWith("item:") ? grade?.anchors?.find((x) => `item:${x.itemId}` === pin.key)?.page : grade?.adjustments[Number(pin.key.slice(4))]?.page;
                  return (pg ?? 1) === pageNo;
                })}
                activePin={activePin} onPin={(k) => setActivePin((cur) => (cur === k ? null : k))}
                onPlace={placing && grade ? (box) => {
                  const anchors: ItemAnchor[] = [...(grade.anchors ?? []).filter((x) => x.itemId !== placing), { itemId: placing, page: pageNo, box }];
                  void save({ ...grade, anchors }, "edited");
                  setActivePin(`item:${placing}`); setPlacing(null);
                } : undefined} />
            );
          }) : sub.textMd ? <div className="card p-4 text-fs-15"><RichText text={sub.textMd} /></div> : <Empty title={t("noPages")} />}
          {sub.textMd && shownPages.length > 0 && <div className="card p-4 text-sm"><div className="mb-1 text-xs text-faint-text">{t("typedAnswer")}</div><RichText text={sub.textMd} /></div>}
        </div>

        <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start" aria-label={t("grade")} data-testid="grade-panel">
          <GradePanel key={grade.id || `blank:${sub.id}:${q.id}`} grade={grade} q={q} items={items} rubricAll={rubric.data ?? []} sub={sub} busy={busy}
            activePin={activePin} setActivePin={setActivePin} placing={placing} setPlacing={setPlacing} editing={editing} setEditing={setEditing}
            onToggle={toggle} onSave={save} onApprove={approve} onRegrade={regrade} onApproveAll={approveAll} onEditItem={editItem} onAddItem={addItem} />
        </aside>
      </div>
      <Modal open={help} onClose={() => setHelp(false)} title={t("shortcuts.title")} size="sm">
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-sm">
          {([["1–9", "toggle"], ["A", "approve"], ["J / K", "student"], ["R", "regrade"], ["[ / ]", "question"], ["?", "show"]] as const).map(([k, v]) => (
            <div key={k} className="contents"><dt><kbd className="kbd">{k}</kbd></dt><dd className="text-muted">{t(`shortcuts.${v}`)}</dd></div>
          ))}
        </dl>
      </Modal>
    </div>
  );
}

function GradePanel({ grade, q, items, rubricAll, sub, busy, activePin, setActivePin, placing, setPlacing, editing, setEditing, onToggle, onSave, onApprove, onRegrade, onApproveAll, onEditItem, onAddItem }: {
  grade: QuestionGrade; q: AssignmentQuestion; items: RubricItem[]; rubricAll: RubricItem[]; sub: Submission; busy: string | null;
  activePin: string | null; setActivePin: (k: string | null) => void; placing: string | null; setPlacing: (k: string | null) => void;
  editing: string | null; setEditing: (id: string | null) => void;
  onToggle: (id: string) => void; onSave: (g: QuestionGrade, s: "approved" | "edited") => Promise<boolean>; onApprove: () => void; onRegrade: () => void; onApproveAll: () => void;
  onEditItem: (item: RubricItem, p: { label: string; points: number }) => void; onAddItem: (k: "deduction" | "credit") => void;
}) {
  const t = useT("app.learn.teach.grading");
  const tc = useT("app.common");
  const [feedback, setFeedback] = useState(grade.feedbackMd);
  const [fbMode, setFbMode] = useState<"write" | "preview">("preview");
  const [adjs, setAdjs] = useState<Adjustment[]>(grade.adjustments);
  useEffect(() => { setAdjs(grade.adjustments); }, [grade.adjustments]);
  useEffect(() => { setFeedback(grade.feedbackMd); }, [grade.feedbackMd]);
  const blank = !grade.id; // nobody has graded this question yet: the first rubric item, adjustment or approval grades it
  const pending = isPending(grade);
  const reviewed = grade.status === "approved" || grade.status === "edited";
  const score = pending || (blank && !adjs.length) ? null : scoreFor({ ...grade, adjustments: adjs }, rubricAll);
  const saveAdjs = (next: Adjustment[]) => { setAdjs(next); void onSave(withAdjustments({ ...grade, feedbackMd: feedback }, next, rubricAll), "edited"); };

  // A key hint inside a button: drawn from the button's own text colour so it reads on ink and on the neutral fill.
  const hint = "ms-1 hidden h-5 min-w-5 place-items-center rounded-md bg-[color-mix(in_oklab,currentColor_14%,transparent)] px-1 text-xs font-medium md:inline-grid";
  return (
    <>
      <div className="card p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-fs-13 text-muted">{sub.studentName}</div>
            <div className="mt-1 font-display text-fs-28 font-[650] leading-[34px] tabular-nums tracking-[-0.022em]" data-testid="question-score">{score === null ? "–" : fmtScore(score)}<span className="font-sans text-fs-15 font-normal tracking-normal text-faint-text"> / {fmtScore(q.points)}</span></div>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            {pending || blank ? <Pill tone="faint">{t("notGraded")}</Pill> : reviewed ? <Pill tone="success">{grade.status === "approved" ? t("approved") : t("edited")}</Pill> : <Pill tone="grade">{t("legend.draft")}</Pill>}
            {grade.aiConfidence !== null && !pending && (
              grade.aiConfidence < 0.8
                ? <span title={t("confidenceTitle")} className="badge badge-warn" data-testid="ai-confidence">{t("lowConfidence", { pct: Math.round(grade.aiConfidence * 100) })}</span>
                : <span title={t("confidenceTitle")} className="text-xs text-muted" data-testid="ai-confidence">{t("confidence", { pct: Math.round(grade.aiConfidence * 100) })}</span>
            )}
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" className="btn btn-primary" disabled={pending} onClick={onApprove} data-testid="approve"><LearnGlyph name="check" className="size-4" />{t("approve")} <kbd className={hint}>A</kbd></button>
          <button type="button" className="btn btn-secondary" disabled={busy === "regrade" || blank} onClick={onRegrade}>{busy === "regrade" ? <Spinner className="size-3.5" /> : <LearnGlyph name="retry" className="size-4" />}{t("regrade")} <kbd className={hint}>R</kbd></button>
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-block mt-2" disabled={busy === "all"} onClick={onApproveAll} data-testid="approve-all">{busy === "all" && <Spinner className="size-3" />}{t("approveAll", { label: q.label })}</button>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3"><h3 className="text-sm font-semibold">{t("rubric")}</h3><span className="text-xs text-faint-text">{items.some((i) => i.kind === "deduction") ? t("fromPoints", { points: fmtScore(q.points) }) : t("fromZero")}</span></div>
        <ul className="-mx-2 space-y-0.5" data-testid="rubric-items">
          {items.map((it, k) => {
            const on = grade.appliedItems.includes(it.id);
            const pinKey = `item:${it.id}`;
            const hasPin = grade.anchors?.some((x) => x.itemId === it.id);
            if (editing === it.id) return <li key={it.id} className="px-2 py-1"><ItemEditor item={it} onCancel={() => setEditing(null)} onSave={(p) => onEditItem(it, p)} /></li>;
            return (
              <li key={it.id} className={cx("flex items-center gap-0.5 rounded-xl pe-1 transition-colors duration-[var(--t-1)]", activePin === pinKey ? "bg-[var(--pressed)]" : on ? "bg-accent-soft" : "hover:bg-[var(--hover)]")}>
                <button type="button" aria-pressed={on} disabled={pending} onClick={() => onToggle(it.id)} onMouseEnter={() => hasPin && setActivePin(pinKey)}
                  data-testid="rubric-item" data-on={on}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-2 text-start text-sm transition-transform duration-[var(--t-1)] active:scale-[0.99] disabled:opacity-50">
                  <kbd className={cx("grid size-6 shrink-0 place-items-center rounded-md font-sans text-xs font-semibold transition-colors duration-[var(--t-2)]", on ? "bg-accent text-accent-fg" : "bg-[var(--hover)] text-muted")}>{k + 1}</kbd>
                  <span className={cx("min-w-0 flex-1", !on && "text-muted")}>{it.label}</span>
                  <span className={cx("shrink-0 tabular-nums font-medium", !on ? "text-faint-text" : it.kind === "deduction" ? "text-danger-text" : "text-success-text")}>{fmtPoints(it.points)}</span>
                </button>
                {on && <button type="button" className="icon-btn icon-btn-sm" aria-pressed={placing === it.id} aria-label={hasPin ? t("movePinFor", { label: it.label }) : t("pinOnPage", { label: it.label })} title={hasPin ? t("movePin") : t("pinHere")} onClick={() => setPlacing(placing === it.id ? null : it.id)}><LearnGlyph name="pin" /></button>}
                <button type="button" className="icon-btn icon-btn-sm" aria-label={t("editItem", { label: it.label })} title={t("editForEveryone")} onClick={() => setEditing(it.id)}><LearnGlyph name="edit" /></button>
              </li>
            );
          })}
        </ul>
        <div className="-ms-2 mt-2 flex gap-1">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAddItem("deduction")}><LearnGlyph name="minus" className="size-3.5" />{t("deduction")}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAddItem("credit")}><LearnGlyph name="plus" className="size-3.5" />{t("credit")}</button>
        </div>
        <p className="mt-2 text-xs text-faint-text">{t("rescoreNote")}</p>
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">{t("adjustments")}</h3>
          <button type="button" className="btn btn-ghost btn-sm -me-2" disabled={pending} onClick={() => setAdjs([...adjs, { points: -1, reason: "" }])}><LearnGlyph name="plus" className="size-3.5" />{tc("add")}</button></div>
        {!adjs.length ? <p className="text-fs-13 text-muted">{t("adjustmentsHint")}</p> : (
          <ul className="space-y-2">
            {adjs.map((ad, k) => (
              <li key={k} className={cx("vx-rise -mx-1 flex items-center gap-1.5 rounded-xl p-1 transition-colors duration-[var(--t-1)]", activePin === `adj:${k}` && "bg-[var(--pressed)]")}>
                <button type="button" className="btn btn-secondary btn-sm w-9 shrink-0 !px-0 tabular-nums" aria-label={t("flipSign")} onClick={() => saveAdjs(adjs.map((x, j) => (j === k ? { ...x, points: -x.points } : x)))}>{ad.points >= 0 ? "+" : "−"}</button>
                <label className="sr-only" htmlFor={`adj-p-${k}`}>{t("points")}</label>
                <input id={`adj-p-${k}`} type="number" step={0.5} min={0} className="input input-sm w-16 shrink-0 !px-2 text-end tabular-nums" value={Math.abs(ad.points)}
                  onChange={(e) => setAdjs(adjs.map((x, j) => (j === k ? { ...x, points: Math.sign(x.points || -1) * Math.abs(Number(e.target.value)) } : x)))} onBlur={() => saveAdjs(adjs)} />
                <label className="sr-only" htmlFor={`adj-r-${k}`}>{t("reason")}</label>
                <input id={`adj-r-${k}`} className="input input-sm min-w-0 flex-1" placeholder={t("reason")} value={ad.reason}
                  onChange={(e) => setAdjs(adjs.map((x, j) => (j === k ? { ...x, reason: e.target.value } : x)))} onBlur={() => saveAdjs(adjs)} />
                <button type="button" className="icon-btn icon-btn-sm" aria-label={t("removeAdjustment")} title={t("removeAdjustment")} onClick={() => saveAdjs(adjs.filter((_, j) => j !== k))}><LearnGlyph name="x" /></button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">{t("feedback")}</h3>
          <Segmented label={t("feedbackView")} size="sm" value={fbMode} onChange={setFbMode} options={[{ value: "preview", label: t("preview") }, { value: "write", label: tc("edit") }]} /></div>
        {fbMode === "write" ? (
          <>
            <label htmlFor="fb" className="sr-only">{t("feedbackFor", { name: sub.studentName })}</label>
            <textarea id="fb" className="textarea min-h-28 resize-y" value={feedback} autoFocus onChange={(e) => setFeedback(e.target.value)}
              onBlur={() => { if (feedback !== grade.feedbackMd) void onSave({ ...grade, adjustments: adjs, feedbackMd: feedback }, "edited"); }} />
            <p className="field-help">{t("feedbackHint")}</p>
          </>
        ) : (
          <button type="button" className="-mx-2 block w-[calc(100%+16px)] rounded-xl px-2 py-1.5 text-start text-sm transition-colors duration-[var(--t-1)] hover:bg-[var(--hover)]" onClick={() => setFbMode("write")} aria-label={t("editFeedback")} title={t("editFeedback")}>
            {feedback.trim() ? <RichText text={feedback} /> : <span className="text-faint-text">{t("noFeedback")}</span>}
          </button>
        )}
      </div>
    </>
  );
}

function ItemEditor({ item, onSave, onCancel }: { item: RubricItem; onSave: (p: { label: string; points: number }) => void; onCancel: () => void }) {
  const t = useT("app.learn.teach.grading");
  const tc = useT("app.common");
  const [label, setLabel] = useState(item.label);
  const [points, setPoints] = useState(Math.abs(item.points));
  return (
    <form className="vx-fade space-y-2 rounded-xl bg-[var(--hover)] p-2" onSubmit={(e) => { e.preventDefault(); onSave({ label: label.trim() || item.label, points }); }} data-testid="item-editor">
      <div className="flex items-center gap-2">
        <span aria-hidden className="w-4 shrink-0 text-center text-sm font-semibold">{item.kind === "deduction" ? "−" : "+"}</span>
        <label className="sr-only" htmlFor={`ie-p-${item.id}`}>{t("points")}</label>
        <input id={`ie-p-${item.id}`} type="number" min={0} step={0.5} className="input input-sm w-16 shrink-0 !px-2 text-end tabular-nums" value={points} onChange={(e) => setPoints(Math.abs(Number(e.target.value)))} autoFocus />
        <label className="sr-only" htmlFor={`ie-l-${item.id}`}>{t("label")}</label>
        <input id={`ie-l-${item.id}`} className="input input-sm min-w-0 flex-1" value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="flex justify-end gap-2"><button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{tc("cancel")}</button><button type="submit" className="btn btn-secondary btn-sm">{t("saveForEveryone")}</button></div>
    </form>
  );
}

function ReleaseDialog({ ctx, selected, onClose, onDone }: { ctx: AssignmentCtx; selected: Set<string>; onClose: () => void; onDone: () => void }) {
  const { a, subs } = ctx;
  const t = useT("app.learn.teach.grading.releaseDialog");
  const tc = useT("app.common");
  const cls = ctx.cls!;
  const edu = useEdu();
  const { toast } = useApp();
  const list = subs.data ?? [];
  const [scope, setScope] = useState<"all" | "selected">(selected.size ? "selected" : "all");
  const [lms, setLms] = useState(!!cls.lms && !!a.lms);
  const [busy, setBusy] = useState(false);
  const [guidance, setGuidance] = useState<string | null>(null);
  const targets = releasable(list, scope === "selected" ? selected : null);
  const unreviewed = gradable(list).filter((s) => s.status === "graded" || s.status === "grading" || s.status === "submitted").length;
  const provider = cls.lms?.provider === "canvas" ? "Canvas" : "Google Classroom";

  async function release(withLms: boolean) {
    setBusy(true); setGuidance(null);
    try {
      const r = await edu.release(a.id, { ...(scope === "selected" ? { submissionIds: [...selected] } : {}), lms: withLms });
      const n = r.released.length;
      toast(t(withLms ? "releasedLms" : "released", { count: n, provider }), "success");
      await subs.reload();
      onDone();
    } catch (e) {
      const err = e as { code?: string; body?: { error?: { guidance?: string } } };
      if (err.code && /passback|lms_passback_not_allowed|ProjectPermissionDenied/i.test(err.code)) {
        setGuidance(err.body?.error?.guidance ?? t("guidanceDefault", { provider }));
      } else toast(errorMessage(e), "error");
    } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={t("title")} description={t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{tc("cancel")}</button>
        {guidance ? <button type="button" className="btn btn-primary" disabled={busy || !targets.length} onClick={() => release(false)}>{t("onlyHere")}</button>
          : <button type="button" className="btn btn-primary" disabled={busy || !targets.length} onClick={() => release(lms)} data-testid="release-confirm">{busy && <Spinner className="size-3.5" />}{t("releaseTo", { count: targets.length })}</button>}
      </>}>
      <div className="space-y-3 text-sm">
        <fieldset className="group">
          <legend className="sr-only">{t("who")}</legend>
          <label className="group-row cursor-pointer !items-start">
            <input type="radio" name="rel" className="mt-0.5 size-4 shrink-0 accent-[var(--fill)]" checked={scope === "all"} onChange={() => setScope("all")} />
            <span className="min-w-0"><span className="group-title">{t("everyone")}</span> <span className="text-muted">({releasable(list, null).length})</span>{unreviewed > 0 && <span className="group-detail block">{t("stillDrafts", { count: unreviewed })}</span>}</span>
          </label>
          <label className={cx("group-row !items-start", selected.size ? "cursor-pointer" : "opacity-50")}>
            <input type="radio" name="rel" className="mt-0.5 size-4 shrink-0 accent-[var(--fill)]" disabled={!selected.size} checked={scope === "selected"} onChange={() => setScope("selected")} />
            <span className="min-w-0"><span className="group-title">{t("selected")}</span> <span className="text-muted">({t("selectedCount", { count: releasable(list, selected).length, total: selected.size })})</span><span className="group-detail block">{t("selectedHint")}</span></span>
          </label>
        </fieldset>
        {cls.lms && (
          <label className="flex cursor-pointer items-start gap-3 px-4 py-1">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--fill)]" checked={lms} onChange={(e) => setLms(e.target.checked)} />
            <span className="min-w-0">{t("sendTo", { provider })}{!a.lms && <span className="block text-fs-13 text-muted">{t("notPosted", { provider })}</span>}</span>
          </label>
        )}
        {guidance && <div role="alert" className="banner banner-warn vx-rise !items-start"><i aria-hidden className="dot mt-2.5" /><div className="banner-text"><div className="font-medium">{t("didntTake", { provider })}</div><p className="mt-0.5 text-fs-13 text-muted">{guidance}</p></div></div>}
      </div>
    </Modal>
  );
}
