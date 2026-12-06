"use client";
// Live cards for tavix-* links in replies (education contract §4): a playable quiz, a test launcher, a deck with a
// 3-card flip preview, and summary cards for notes, plans and sets. "Study now" / "Open …" open the study overlay over
// this chat (/app?study=…, components/learn/overlay). Data comes from control and is cached per tab (createCache), so
// a streaming reply that re-renders never refetches. A grading batch (`tavix-batch:`) shows its scores table with
// Review (the grading overlay /app?grade=<id>), exports and pass back; an assignment opens the same overlay.
import { isSelfHosted } from "../../../lib/edition";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "../../../platform/router";
import { planDef } from "@hermes/protocol";
import type { BatchSummary, PaidPlanId, QuizAnswerResult, DeckDetail, Notes, Quiz, QuizResponse, StudyPlan, StudySetDetail } from "@hermes/protocol";
import { isSubmitted, type EduApi } from "@hermes/client/edu";
import { SkeletonText, copyText, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { LearnGlyph, ProgressBar, Ring, ToolTile, pill, toolOfKind, useEdu, useLoad, clock, useRelDay } from "../ui";
import { BatchActions } from "../teach/batch";
import { feedbackText, statsLine } from "../teach/batch-logic";
import { fmtScore } from "../teach/grading-model";
import { SubmissionPill } from "../teach/kit";
import { QuestionView } from "../quiz/question";
import { isAnswered } from "../quiz/logic";
import { FlipCard } from "../cards/flip-card";
import { ChatLink as Link } from "../overlay/link";
import { studyHref } from "../overlay/target";
import { chatHref } from "../lib";
import { createCache, excerpt } from "./logic";

const cache = createCache<unknown>();
/** The card strings, the count formats shared by the learn screens, and the common words. */
function useCardT() {
  return { t: useT("app.learn.chat.cards"), c: useT("app.learn.ui.count"), cm: useT("app.common") };
}
function useCached<T>(key: string, load: (edu: EduApi) => Promise<T>): { data: T | null; error: string | null } {
  const edu = useEdu();
  const [s, setS] = useState<{ key: string; data: T | null; error: string | null }>({ key: "", data: null, error: null });
  useEffect(() => {
    let live = true;
    (cache.get(key, () => load(edu)) as Promise<T>).then((data) => { if (live) setS({ key, data, error: null }); }, (e) => { if (live) setS({ key, data: null, error: errorMessage(e) }); });
    return () => { live = false; };
  }, [key, edu]); // eslint-disable-line react-hooks/exhaustive-deps
  return s.key === key ? { data: s.data, error: s.error } : { data: null, error: null };
}

/** `[label](tavix-<kind>:<id>)` → the right live card. */
export function EduLinkCard({ kind, id, label }: { kind: string; id: string; label: string }) {
  return <EduBoundary kind={kind} id={id} label={label}><EduCardBody kind={kind} id={id} label={label} /></EduBoundary>;
}

/** A card that throws while rendering costs only itself: it shows a short message with Try again. */
class EduBoundary extends Component<{ kind: string; id: string; label: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn("[edu-card] render failed", this.props.kind, e); }
  render() {
    if (!this.state.failed) return this.props.children;
    const { kind, id, label } = this.props;
    return <CardCrashed kind={kind} id={id} label={label} onRetry={() => { cache.drop(`${kind}:${id}`); this.setState({ failed: false }); }} />;
  }
}
function CardCrashed({ kind, id, label, onRetry }: { kind: string; id: string; label: string; onRetry: () => void }) {
  const { t } = useCardT();
  return (
    <Shell kind={kind} title={label} meta={t("cardFailed")} testid="edu-card-error" id={id}
      footer={<button type="button" className={pill("secondary")} onClick={onRetry}>{t("cardRetry")}</button>} />
  );
}

function EduCardBody({ kind, id, label }: { kind: string; id: string; label: string }) {
  switch (kind) {
    case "quiz": return <QuizCard id={id} label={label} />;
    case "test": return <TestCard id={id} label={label} />;
    case "deck": return <DeckCard id={id} label={label} />;
    case "notes": return <NotesCard id={id} label={label} />;
    case "plan": return <PlanCard id={id} label={label} />;
    case "set": return <SetCard id={id} label={label} />;
    case "assignment": return <AssignmentCard id={id} label={label} />;
    case "batch": return <BatchCard id={id} label={label} />;
    default: return <span>{label}</span>;
  }
}

/** The "cards made by Vixi" pattern: header (tile + title + one muted line + optional badge), body, footer with one
 * ink primary on the right (quiet actions before it). Radius 16 and 16 px padding, like every card in the thread. */
function Shell({ kind, title, meta, badge, children, testid, id, footer }: { kind: string; title: ReactNode; meta?: ReactNode; badge?: ReactNode; children?: ReactNode; testid: string; id: string; footer?: ReactNode }) {
  return (
    <div className={cx("card lr-chat-card not-prose", testid === "edu-card-loading" ? "vx-rise" : "vx-fade")} data-testid={testid} data-edu-kind={kind} data-edu-id={id}>
      <div className="lr-chat-card-head">
        <ToolTile tool={toolOfKind(kind)} />
        <div className="min-w-0 flex-1">
          <p className="lr-chat-card-title truncate">{title}</p>
          {meta && <p className="lr-chat-card-meta truncate">{meta}</p>}
        </div>
        {badge}
      </div>
      {children && <div className="lr-chat-card-body">{children}</div>}
      {footer && <div className="lr-chat-card-foot">{footer}</div>}
    </div>
  );
}

function Loading({ kind, label, id }: { kind: string; label: string; id: string }) {
  return (
    <Shell kind={kind} title={label} meta={<span aria-hidden className="skel mt-1 inline-block h-2.5 w-28" />} testid="edu-card-loading" id={id}>
      <div aria-busy="true"><SkeletonText lines={2} /></div>
    </Shell>
  );
}
function Failed({ kind, label, id, error }: { kind: string; label: string; id: string; error: string }) {
  const { t } = useCardT();
  return <Shell kind={kind} title={label} meta={t("notAvailable", { error })} testid="edu-card-error" id={id} />;
}

// ── quiz (playable inline) ────────────────────────────────────────────────────
function QuizCard({ id, label }: { id: string; label: string }) {
  const { t, c, cm } = useCardT();
  const edu = useEdu();
  const { data: quiz, error } = useCached<Quiz>(`quiz:${id}`, (e) => e.quiz(id));
  const [i, setI] = useState(0);
  const [values, setValues] = useState<Record<string, QuizResponse>>({});
  const [results, setResults] = useState<Record<string, QuizAnswerResult>>({});
  const [attempt, setAttempt] = useState<Promise<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ score: number; max: number } | null>(null);
  if (error) return <Failed kind="quiz" label={label} id={id} error={error} />;
  if (!quiz) return <Loading kind="quiz" label={label} id={id} />;
  const qs = quiz.questions;
  const q = qs[Math.min(i, qs.length - 1)];
  const total = qs.length;
  const answered = Object.keys(results).length;

  const attemptId = () => {
    const p = attempt ?? edu.startAttempt(quiz.id).then((a) => a.id);
    if (!attempt) { setAttempt(p); p.catch(() => setAttempt(null)); }
    return p;
  };
  const check = async (v: QuizResponse) => {
    if (!q || busy || results[q.id] || !isAnswered(q, v)) return;
    setBusy(true); setErr(null);
    try {
      const r = await edu.answer(await attemptId(), { questionId: q.id, response: v });
      setResults((x) => ({ ...x, [q.id]: r }));
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const next = async () => {
    if (i < total - 1) { setI(i + 1); return; }
    setBusy(true); setErr(null);
    try {
      const f = await edu.finishAttempt(await attemptId());
      setDone({ score: isSubmitted(f) ? 0 : f.score, max: f.max });
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const restart = () => { setI(0); setValues({}); setResults({}); setAttempt(null); setDone(null); setErr(null); };

  const meta = quiz.mode === "test" ? t("quizMetaTest", { count: total }) : c("question", { count: total });
  const footer = (
    <>
      <Link href={studyHref(`quiz:${quiz.id}`)} className={pill("ghost")} data-testid="quiz-full-screen"><LearnGlyph name="expand" className="size-4" />{t("openFullScreen")}</Link>
      <Link href={`/app/learn/print/quiz/${quiz.id}?print=1`} className={pill("ghost")}><LearnGlyph name="printer" className="size-4" />{t("exportPdf")}</Link>
    </>
  );
  if (done) {
    const ratio = done.max ? done.score / done.max : 0;
    const correct = qs.filter((x) => results[x.id]?.correct).length;
    return (
      <Shell kind="quiz" title={quiz.title || label} meta={meta} testid="quiz-card" id={id} footer={footer}>
        <div className="flex items-center gap-4" data-testid="quiz-card-done">
          <Ring value={ratio} size={64} stroke={6} label={<span className="text-fs-15">{Math.round(ratio * 100)}%</span>} tone={ratio >= 0.5 ? "accent" : "warn"} />
          <div>
            <p className="text-fs-15 font-semibold" data-testid="quiz-card-score">{t("score", { correct, total })}</p>
            <p className="text-sm text-muted">{t(ratio >= 0.8 ? "pointsNice" : "pointsRetry", { score: done.score, max: done.max })}</p>
            <button type="button" className={cx(pill("ghost", "sm"), "-ms-2.5 mt-1")} onClick={restart}><LearnGlyph name="retry" className="size-4" />{cm("retry")}</button>
          </div>
        </div>
      </Shell>
    );
  }
  if (!q) return <Shell kind="quiz" title={quiz.title || label} meta={t("noQuestions")} testid="quiz-card" id={id} footer={footer} />;
  const r = results[q.id] ?? null;
  return (
    <Shell kind="quiz" title={quiz.title || label} meta={meta} testid="quiz-card" id={id} footer={footer}>
      <div className="mb-3 flex items-center gap-3">
        <ProgressBar value={answered / total} label={t("quizProgress")} className="flex-1" />
        <span className="shrink-0 text-xs tabular-nums text-muted" data-testid="quiz-card-progress">{Math.min(i + 1, total)} / {total}</span>
      </div>
      <QuestionView
        key={q.id} q={q} number={i + 1} compact instant value={values[q.id]} result={r} busy={busy}
        onChange={(v) => setValues((x) => ({ ...x, [q.id]: v }))} onSubmit={(v) => void check(v)}
      />
      {err && <p role="alert" className="mt-2 text-fs-13 text-danger-text">{err}</p>}
      {r && (
        <div className="mt-3 flex justify-end">
          <button type="button" className={pill("primary")} onClick={() => void next()} disabled={busy} data-testid="quiz-card-next">
            {i < total - 1 ? <>{cm("next")}<LearnGlyph name="next" className="size-4" /></> : t("seeScore")}
          </button>
        </div>
      )}
    </Shell>
  );
}

// ── test launcher ─────────────────────────────────────────────────────────────
function TestCard({ id, label }: { id: string; label: string }) {
  const { t, c } = useCardT();
  const { data: quiz, error } = useCached<Quiz>(`quiz:${id}`, (e) => e.quiz(id));
  if (error) return <Failed kind="test" label={label} id={id} error={error} />;
  if (!quiz) return <Loading kind="test" label={label} id={id} />;
  const points = quiz.questions.reduce((s, q) => s + (q.points ?? 1), 0);
  const topics = [...new Set(quiz.questions.map((q) => q.topic).filter(Boolean))] as string[];
  return (
    <Shell kind="test" title={quiz.title || label} id={id} testid="test-card"
      meta={[c("question", { count: quiz.questions.length }), quiz.timeLimitSec ? t("minutes", { count: Math.round(quiz.timeLimitSec / 60) }) : t("untimed"), quiz.examFormat].filter(Boolean).join(" · ")}
      footer={<>
        <Link href={studyHref(`test:${quiz.id}`)} className={pill("primary")} data-testid="test-start"><LearnGlyph name="timer" className="size-4" />{t("startTest")}</Link>
        <Link href={`/app/learn/print/test/${quiz.id}?print=1`} className={pill("ghost")}><LearnGlyph name="printer" className="size-4" />{t("exportPdf")}</Link>
      </>}>
      <p className="text-sm text-muted">{quiz.timeLimitSec ? t("testSummaryTimed", { points, time: clock(quiz.timeLimitSec) }) : t("testSummary", { points })}</p>
      {topics.length > 0 && <p className="mt-1.5 line-clamp-2 text-xs text-faint-text">{t("covers", { topics: topics.join(", ") })}</p>}
    </Shell>
  );
}

// ── deck: 3-card flip preview ─────────────────────────────────────────────────
function DeckCard({ id, label }: { id: string; label: string }) {
  const { t, c } = useCardT();
  const { data, error } = useCached<{ deck: DeckDetail; due: number }>(`deck:${id}`, async (e) => {
    const [deck, due] = await Promise.all([e.deck(id), e.reviewDue({ deckId: id, limit: 500 }).catch(() => null)]);
    const n = due ? due.counts.new + due.counts.learning + due.counts.review : deck.cards.length;
    return { deck, due: n };
  });
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  if (error) return <Failed kind="deck" label={label} id={id} error={error} />;
  if (!data) return <Loading kind="deck" label={label} id={id} />;
  const { deck, due } = data;
  const preview = deck.cards.slice(0, 3);
  return (
    <Shell kind="deck" title={deck.title || label} id={id} testid="deck-card"
      meta={deck.description ? `${c("card", { count: deck.cards.length })} · ${deck.description}` : c("card", { count: deck.cards.length })}
      footer={<>
        <Link href={studyHref(`deck:${deck.id}`)} className={pill("primary")} data-testid="deck-study-now">
          <LearnGlyph name="cards" className="size-4" />{due > 0 ? t("studyNowDue", { due }) : t("studyNow")}
        </Link>
        <Link href={studyHref(`deck:${deck.id}:cards`)} className={pill("ghost")}>{t("allCards")}</Link>
      </>}>
      <div className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none]">
        {preview.map((c) => (
          <div key={c.id} className="w-[min(70%,13rem)] shrink-0 snap-start">
            <FlipCard card={c} size="sm" flipped={!!flipped[c.id]} onFlip={() => setFlipped((f) => ({ ...f, [c.id]: !f[c.id] }))} />
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-faint-text">{t("tapToFlip")}</p>
    </Shell>
  );
}

// ── summaries ─────────────────────────────────────────────────────────────────
function NotesCard({ id, label }: { id: string; label: string }) {
  const { t, c } = useCardT();
  const { data: n, error } = useCached<Notes>(`notes:${id}`, (e) => e.notes(id));
  if (error) return <Failed kind="notes" label={label} id={id} error={error} />;
  if (!n) return <Loading kind="notes" label={label} id={id} />;
  const depth = t(`depth.${n.depth}`);
  return (
    <Shell kind="notes" title={n.title || label} id={id} testid="notes-card" meta={[depth, n.citations.length ? c("sourceCitation", { count: n.citations.length }) : null].filter(Boolean).join(" · ")}
      footer={<>
        <Link href={studyHref(`notes:${n.id}`)} className={pill("primary")} data-testid="notes-open">{t("openNotes")}</Link>
        <Link href={`/app/learn/print/notes/${n.id}?print=1`} className={pill("ghost")}><LearnGlyph name="printer" className="size-4" />{t("exportPdf")}</Link>
      </>}>
      <p className="line-clamp-3 text-sm text-muted">{excerpt(n.bodyMd)}</p>
    </Shell>
  );
}

function PlanCard({ id, label }: { id: string; label: string }) {
  const { t, c } = useCardT();
  const relDay = useRelDay();
  const { data: p, error } = useCached<StudyPlan>(`plan:${id}`, (e) => e.plan(id));
  if (error) return <Failed kind="plan" label={label} id={id} error={error} />;
  if (!p) return <Loading kind="plan" label={label} id={id} />;
  const done = p.items.filter((x) => x.done).length;
  const nextItem = p.items.find((x) => !x.done);
  return (
    <Shell kind="plan" title={p.title || label} id={id} testid="plan-card"
      meta={[c("session", { count: p.items.length }), p.examAt ? t("exam", { when: relDay(p.examAt) }) : null].filter(Boolean).join(" · ")}
      footer={<Link href={studyHref(`plan:${p.id}`)} className={pill("primary")} data-testid="plan-open">{t("openPlan")}</Link>}>
      <div className="flex items-center gap-3">
        <ProgressBar value={p.items.length ? done / p.items.length : 0} label={t("planProgress")} className="flex-1" />
        <span className="text-xs tabular-nums text-muted">{done}/{p.items.length}</span>
      </div>
      {nextItem && <p className="mt-2 text-sm"><span className="text-muted">{t("next")}{" "}</span>{nextItem.title}{nextItem.at ? <span className="text-faint-text"> · {relDay(nextItem.at)}</span> : null}</p>}
    </Shell>
  );
}

/** What a set card can turn the set into, right in this chat (same composer pre-fill as the set page's "Turn into…"). */
const SET_TURN_INTO = ["notes", "cards", "quiz", "plan"] as const;

function SetCard({ id, label }: { id: string; label: string }) {
  const { t, c } = useCardT();
  const st = useT("app.learn.sets");
  const { data: s, error } = useCached<StudySetDetail>(`set:${id}`, (e) => e.set(id));
  if (error) return <Failed kind="set" label={label} id={id} error={error} />;
  if (!s) return <Loading kind="set" label={label} id={id} />;
  const parts = [c("source", { count: s.sources.length }), s.notes.length ? c("note", { count: s.notes.length }) : null, s.decks.length ? c("deck", { count: s.decks.length }) : null, s.quizzes.length ? c("quiz", { count: s.quizzes.length }) : null].filter(Boolean);
  return (
    <Shell kind="set" title={`${s.emoji ? `${s.emoji} ` : ""}${s.title || label}`} id={id} testid="set-card" meta={[s.subject, ...parts].filter(Boolean).join(" · ")}
      footer={<>
        <Link href={studyHref(`set:${s.id}`)} className={pill("primary")} data-testid="set-open">{t("openSet")}</Link>
        <span className="flex flex-wrap items-center gap-1" role="group" aria-label={st("turnInto")} data-testid="set-turn-into">
          <span className="px-1 text-xs text-faint-text">{st("turnInto")}</span>
          {SET_TURN_INTO.map((k) => (
            <Link key={k} href={chatHref({ q: st(`turnPrompt.${k}`, { title: s.title || label }), set: s.id })} className={pill("ghost")} data-testid={`set-turn-${k}`}>
              {st(`menu.${k}`)}
            </Link>
          ))}
        </span>
      </>}>
      {s.description ? <p className="line-clamp-2 text-sm text-muted">{s.description}</p> : <p className="text-sm text-muted">{t("setBlurb")}</p>}
    </Shell>
  );
}

function AssignmentCard({ id, label }: { id: string; label: string }) {
  const { t } = useCardT();
  return (
    <Shell kind="assignment" title={label || t("assignment")} id={id} testid="assignment-card" meta={t("assignment")}
      footer={<Link href={`/app?grade=${encodeURIComponent(id)}`} className={pill("primary")} data-testid="assignment-open">{t("review")}</Link>} />
  );
}

// ── grading batch: scores table + Review / exports / pass back ───────────────
/** Free plan: one line + one tap to checkout (/app/billing?start=<plan> opens it at once). Grading by hand still works. */
function GradeUpgrade({ plan }: { plan: PaidPlanId }) {
  const { t } = useCardT();
  const { billing } = useApp();
  const name = planDef(plan).name;
  if (isSelfHosted()) return null;
  return (
    <div className="banner mb-3" data-testid="batch-upgrade">
      <LearnGlyph name="sparkle" />
      <p className="banner-text">{t("gradeUpgrade", { plan: name })}</p>
      <Link href={`/app/billing?start=${plan}&interval=month`} className={pill("secondary", "sm")} data-testid="batch-upgrade-cta">
        {billing?.trialEligible !== false ? t("gradeUpgradeTry", { plan: name }) : t("gradeUpgradeCta", { plan: name })}
      </Link>
    </div>
  );
}

function BatchCard({ id, label }: { id: string; label: string }) {
  const { t } = useCardT();
  const bt = useT("app.learn.teach.batch");
  const edu = useEdu();
  const { toast } = useApp();
  const grade = useSearchParams()?.get("grade") ?? null;
  // Not cached: approving in the overlay changes the scores, so closing it (grade param gone) refetches.
  const s = useLoad<BatchSummary>(`batch:${id}`, () => edu.batchSummary(id));
  const wasOpen = useRef(false);
  useEffect(() => {
    if (grade === id) wasOpen.current = true;
    else if (wasOpen.current && !grade) { wasOpen.current = false; void s.reload(); }
  }, [grade, id, s]);
  // Free plan: after checkout (another page / tab) the card refetches on focus, so the upgrade strip goes away.
  const gated = s.data?.aiGrading === false;
  useEffect(() => {
    if (!gated) return;
    const onVis = () => { if (document.visibilityState === "visible") void s.reload(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [gated, s]);
  if (s.error && !s.data) return <Failed kind="assignment" label={label} id={id} error={s.error} />;
  if (!s.data) return <Loading kind="assignment" label={label} id={id} />;
  const { assignment: a, rows, lms } = s.data;
  const copy = async (submissionId: string) => {
    try {
      const sub = (await edu.submissions(a.id)).find((x) => x.id === submissionId);
      if (sub && await copyText(feedbackText(a, sub, bt))) toast(t("feedbackCopied", { name: sub.studentName }), "success");
    } catch (e) { toast(errorMessage(e), "error"); }
  };
  return (
    <Shell kind="assignment" title={a.title || label} id={id} testid="batch-card" meta={statsLine(s.data, bt)}
      footer={<BatchActions a={a} lms={lms} onPassedBack={() => void s.reload()}
        review={<Link href={`/app?grade=${encodeURIComponent(a.id)}`} className={pill("primary")} data-testid="batch-review"><LearnGlyph name="grade" className="size-4" />{t("review")}</Link>} />}>
      {gated && s.data.upgradePlan && s.data.stats.graded < s.data.stats.total && <GradeUpgrade plan={s.data.upgradePlan} />}
      {rows.length ? (
        <div className="-mx-4 overflow-x-auto">
          <table className="w-full text-sm" data-testid="batch-table">
            <thead>
              <tr className="border-b border-border text-start text-xs text-faint-text">
                <th className="px-4 py-2 text-start font-medium">{t("colStudent")}</th>
                <th className="px-2 py-2 text-end font-medium">{t("colScore")}</th>
                <th className="px-2 py-2 text-start font-medium">{t("colStatus")}</th>
                <th className="w-px px-4 py-2"><span className="sr-only">{t("colFeedback")}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.submissionId} data-testid="batch-row" data-flagged={r.flagged || undefined}>
                  <td className="max-w-[12rem] truncate px-4 py-2 font-medium">{r.studentName}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-end tabular-nums" data-testid="batch-score">{fmtScore(r.total)}<span className="text-faint-text">/{fmtScore(r.max)}</span></td>
                  <td className="whitespace-nowrap px-2 py-2">
                    <span className="inline-flex items-center gap-1.5"><SubmissionPill status={r.status} />
                      {r.flagged && <span className="inline-flex items-center gap-1 text-xs text-warn" title={t("flagTitle")} data-testid="batch-flag"><LearnGlyph name="flag" className="size-4" />{t("flagCheck")}</span>}</span>
                  </td>
                  <td className="px-4 py-2 text-end">
                    <button type="button" className="icon-btn" aria-label={t("copyFeedbackFor", { name: r.studentName })} title={t("copyFeedback")} onClick={() => void copy(r.submissionId)} data-testid="batch-copy">
                      <LearnGlyph name="copy" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-muted">{t("nothingHandedIn")}</p>}
      {/* Free plan: the upgrade strip above says it; Vixi won't grade, so the "Vixi grades against it" hint would mislead. */}
      {rows.length > 0 && s.data.stats.graded === 0 && !gated && (
        <p className="mt-3 text-fs-13 text-muted" data-testid="batch-hint">{t("notGradedHint")}</p>
      )}
    </Shell>
  );
}
