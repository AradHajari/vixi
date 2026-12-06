"use client";
// Quiz player (study overlay ?study=quiz:<id> / test:<id>): practice (one question at a time, instant check,
// explanation with its source) and timed tests (timer, flags, a review screen before submitting). Results: ring,
// by-topic breakdown, review answers, retry missed. An attempt the server only records ("submitted", e.g. graded
// work) ends on a "Handed in" screen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AttemptFinish, Quiz, QuizQuestion, QuizResponse, StudySetDetail } from "@hermes/protocol";
import { checkAnswer, isSubmitted, summarizeAttempt, type AnswerReply } from "@hermes/client/edu";
import { ErrorBox, Modal, Skeleton, Spinner, cx } from "../../ui";
import { Vixi } from "../../brand/vixi";
import { useT } from "../../i18n/provider";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { chatHref } from "../lib";
import { ChatLink as Link } from "../overlay/link";
import { useStudyClose, useStudyTitle } from "../overlay/context";
import { studyHref } from "../overlay/target";
import { Kbd, LearnGlyph, LearnPage, ProgressBar, Ring as RingView, StatusChip, ToolTile, clock, pill, useEdu, useLoad } from "../ui";
import { isAnswered, topicRows, verdictKey } from "./logic";
import { QuestionView } from "./question";

type Phase = "intro" | "playing" | "review" | "results" | "answers" | "submitted";

export function QuizPlayer({ id, test = false }: { id: string; test?: boolean }) {
  const t = useT("app.learn.quiz.player");
  const tc = useT("app.common");
  const edu = useEdu();
  const { toast } = useApp();
  const close = useStudyClose();
  const quiz = useLoad<Quiz>(`quiz:${id}`, () => edu.quiz(id));
  const q = quiz.data;
  const set = useLoad<StudySetDetail | null>(q?.setId ? `set:${q.setId}` : null, () => edu.set(q!.setId!).catch(() => null));
  const testMode = test || q?.mode === "test";
  const inSheet = useStudyTitle(q?.title);
  // Retry missed: only these question ids (null = the whole quiz).
  const [only, setOnly] = useState<string[] | null>(null);
  const questions = useMemo<QuizQuestion[]>(() => (q ? (only ? q.questions.filter((x) => only.includes(x.id)) : q.questions) : []), [q, only]);

  const [phase, setPhase] = useState<Phase>("intro");
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [idx, setIdx] = useState(0);
  const [responses, setResponses] = useState<Record<string, QuizResponse>>({});
  const [results, setResults] = useState<Record<string, AnswerReply>>({});
  const [sent, setSent] = useState<Record<string, string>>({});
  const [flags, setFlags] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);
  const [finish, setFinish] = useState<AttemptFinish | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async () => {
    setError(null);
    try {
      const a = await edu.startAttempt(id);
      setAttemptId(a.id);
      const limit = testMode ? (a.timeLimitSec ?? q?.timeLimitSec ?? null) : null;
      setDeadline(limit ? Date.parse(a.startedAt) + limit * 1000 : null);
      setIdx(0); setResponses({}); setResults({}); setSent({}); setFlags(new Set()); setFinish(null);
      setPhase("playing");
    } catch (e) { setError(errorMessage(e)); }
  }, [edu, id, testMode, q?.timeLimitSec]);

  // Practice starts right away; tests show a start screen first.
  const autostarted = useRef(false);
  useEffect(() => {
    if (q && !testMode && phase === "intro" && !autostarted.current) { autostarted.current = true; void start(); }
  }, [q, testMode, start, phase]);

  const current = questions[idx];
  const sourceLabel = useCallback((sid: string) => set.data?.sources.find((s) => s.id === sid)?.title, [set.data]);

  const send = useCallback(async (question: QuizQuestion, response: QuizResponse) => {
    if (!attemptId) return null;
    const key = JSON.stringify(response);
    const r = await edu.answer(attemptId, { questionId: question.id, response });
    setResults((m) => ({ ...m, [question.id]: r }));
    setSent((m) => ({ ...m, [question.id]: key }));
    return r;
  }, [attemptId, edu]);

  /** Practice: check now and show feedback. */
  const check = async (v?: QuizResponse) => {
    if (!current || checking || results[current.id]) return;
    const response = v ?? responses[current.id];
    if (!isAnswered(current, response)) return;
    setChecking(true);
    try { await send(current, response!); } catch (e) { toast(errorMessage(e), "error"); } finally { setChecking(false); }
  };

  /** Test: save the current answer (when changed) before moving. */
  const flush = useCallback(async () => {
    if (!testMode || !current) return;
    const v = responses[current.id];
    if (!isAnswered(current, v) || sent[current.id] === JSON.stringify(v)) return;
    try { await send(current, v!); } catch (e) { toast(errorMessage(e), "error"); }
  }, [testMode, current, responses, sent, send, toast]);

  const go = async (i: number) => { await flush(); setIdx(Math.max(0, Math.min(questions.length - 1, i))); };

  const submit = useCallback(async () => {
    if (!attemptId || finishing) return;
    setFinishing(true);
    try {
      await flush();
      if (only) {
        // Retrying missed questions: a local summary (finishing would count the skipped ones as missed).
        const answers = questions.map((x) => ({ questionId: x.id, correct: !!results[x.id]?.correct, score: results[x.id]?.score ?? 0 }));
        setFinish(summarizeAttempt(questions, answers));
      } else {
        const f = await edu.finishAttempt(attemptId);
        if (isSubmitted(f)) { setPhase("submitted"); return; }
        setFinish(f);
      }
      setPhase("results");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setFinishing(false); }
  }, [attemptId, finishing, flush, only, questions, results, edu, toast]);

  // Practice: Enter goes on after feedback.
  const next = async () => {
    if (idx < questions.length - 1) setIdx(idx + 1);
    else await submit();
  };
  const onEnterRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onEnterRef.current = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !current || !results[current.id]) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest("textarea, button, a")) return;
    e.preventDefault(); void next();
  };
  useEffect(() => {
    if (phase !== "playing" || testMode) return;
    const onKey = (e: KeyboardEvent) => onEnterRef.current(e);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase, testMode]);

  if (quiz.error && !q) return <LearnPage><ErrorBox onRetry={quiz.reload}>{quiz.error}</ErrorBox></LearnPage>;
  if (!q) return <PlayerSkeleton />;
  const back = q.setId ? { href: studyHref(`set:${q.setId}:${testMode ? "tests" : "quizzes"}`), label: set.data?.title ?? t("studySet") } : null;
  const answeredCount = questions.filter((x) => (testMode ? isAnswered(x, responses[x.id]) : !!results[x.id])).length;
  const backLink = back && <div className="mb-2 flex"><Link href={back.href} className="btn btn-ghost btn-sm page-back"><LearnGlyph name="back" className="size-3.5 rtl:-scale-x-100" />{back.label}</Link></div>;

  if (phase === "intro" && !testMode && !error) return <PlayerSkeleton />;
  if (phase === "intro") {
    return (
      <LearnPage testid="quiz-intro">
        {backLink}
        <div className="lr-result">
          <ToolTile tool={testMode ? "test" : "quiz"} size="lg" />
          <h1 className="lr-result-title">{q.title}</h1>
          <p className="lr-result-text">{[t("questionsCount", { count: questions.length }), testMode && q.timeLimitSec ? t("minutes", { count: Math.round(q.timeLimitSec / 60) }) : null, q.examFormat].filter(Boolean).join(" · ")}</p>
          {testMode && <p className="lr-result-text">{t("testIntro")}</p>}
          {error && <div className="mt-4 self-stretch text-start"><ErrorBox>{error}</ErrorBox></div>}
          <div className="lr-result-actions">
            <button type="button" className={pill("primary", "lg")} onClick={() => void start()} data-testid="start-quiz">{testMode ? t("startTest") : t("startQuiz")}</button>
          </div>
        </div>
      </LearnPage>
    );
  }

  if (phase === "submitted") {
    return (
      <LearnPage testid="quiz-submitted">
        <div className="lr-result">
          {/* MASCOT HOOK: <Vixi state="done" /> from the Shell lane (components/brand/vixi.tsx). */}
          <Vixi state="done" size={96} />
          <h1 className="lr-result-title">{t("handedIn")}</h1>
          <p className="lr-result-text">{t("answersSaved", { count: answeredCount, title: q.title })}</p>
          <div className="lr-result-actions">
            {close ? <button type="button" className={pill("primary", "lg")} onClick={close}>{t("backToChat")}</button>
              : <Link href="/app" className={pill("primary", "lg")}>{t("backToChat")}</Link>}
          </div>
        </div>
      </LearnPage>
    );
  }

  if (phase === "results" && finish) {
    return <Results quiz={q} questions={questions} finish={finish} results={results} back={backLink} retry={!!only}
      onReview={() => { setIdx(0); setPhase("answers"); }}
      onRetryMissed={() => { autostarted.current = false; setOnly(finish.missed); setPhase("intro"); }}
      onRetake={() => { autostarted.current = false; if (only || testMode) { setOnly(null); setPhase("intro"); } else void start(); }} />;
  }

  if (phase === "answers") {
    return (
      <LearnPage testid="quiz-answers">
        <div className="mb-2 flex"><button type="button" onClick={() => setPhase("results")} className="btn btn-ghost btn-sm page-back"><LearnGlyph name="back" className="size-3.5 rtl:-scale-x-100" />{t("results")}</button></div>
        <h1 className="page-title mb-6">{t("yourAnswers")}</h1>
        <ol className="vx-stagger grid gap-3">
          {questions.map((x, i) => {
            const local = testMode && x.answer !== undefined && isAnswered(x, responses[x.id]) ? checkAnswer(x, responses[x.id]!) : null;
            const r = results[x.id] ? { ...local, ...results[x.id]!, explanation_md: results[x.id]!.explanation_md ?? local?.explanation_md, expected: results[x.id]!.expected ?? local?.expected } : null;
            return (
              <li key={x.id} className="card p-4">
                <QuestionView q={x} number={i + 1} value={responses[x.id]} onChange={() => undefined} busy
                  result={r ?? { correct: false, score: 0, max: x.points, expected: local?.expected ?? (x.answer !== undefined ? checkAnswer(x, "").expected : undefined) }}
                  sourceLabel={sourceLabel} compact />
                {!r && <p className="mt-2 text-xs text-faint-text">{t("notAnswered")}</p>}
              </li>
            );
          })}
        </ol>
      </LearnPage>
    );
  }

  if (phase === "review") {
    return (
      <LearnPage testid="test-review">
        <div className="mb-2 flex items-center justify-between gap-3">
          <button type="button" onClick={() => setPhase("playing")} className="btn btn-ghost btn-sm page-back"><LearnGlyph name="back" className="size-3.5 rtl:-scale-x-100" />{t("backToQuestions")}</button>
          {deadline && <Timer deadline={deadline} onExpire={submit} />}
        </div>
        <h1 className="page-title">{t("reviewTitle")}</h1>
        <p className="page-lead">{flags.size ? t("reviewSummaryFlagged", { answered: answeredCount, total: questions.length, flagged: flags.size }) : t("reviewSummary", { answered: answeredCount, total: questions.length })}</p>
        <ul className="group mt-6">
          {questions.map((x, i) => {
            const answered = isAnswered(x, responses[x.id]);
            return (
              <li key={x.id} className="contents">
                <button type="button" onClick={() => { setIdx(i); setPhase("playing"); }} data-testid="review-item" className="group-row">
                  <span className="tile tabular-nums text-fs-13 font-semibold">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{x.prompt_md.replace(/[$*_`#]/g, "").slice(0, 80)}</span>
                  {flags.has(x.id) && <LearnGlyph name="flag" className="size-4 shrink-0 text-warn" />}
                  <StatusChip tone={answered ? "neutral" : "warn"}>{answered ? t("answered") : t("blank")}</StatusChip>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-8 flex justify-end">
          <button type="button" className={cx(pill("primary", "lg"), "max-md:w-full")} onClick={() => void submit()} disabled={finishing} data-testid="submit-test">{finishing && <Spinner className="size-4" />}{t("submitTest")}</button>
        </div>
      </LearnPage>
    );
  }

  // ── playing: one header strip (title, gliding progress, count, timer), the question, the action pinned below ──
  if (!current) return <PlayerSkeleton />;
  const result = results[current.id];
  const last = idx === questions.length - 1;
  const qState = (x: QuizQuestion) => (flags.has(x.id) ? (isAnswered(x, responses[x.id]) ? "flaggedAnswered" : "flagged") : isAnswered(x, responses[x.id]) ? "answered" : "none");
  return (
    <div className="lr-session" data-testid="quiz-player">
      <div className="lr-session-top">
        {(only || !inSheet) && <p className="truncate pb-2 text-fs-15 font-semibold tracking-tight">{only ? t("titleMissed", { title: q.title }) : q.title}</p>}
        <div className="flex min-h-7 items-center gap-3">
          <ProgressBar value={questions.length ? answeredCount / questions.length : 0} label={t("progress")} />
          <span className="shrink-0 text-xs tabular-nums text-muted" data-testid="quiz-count">{idx + 1} / {questions.length}</span>
          {deadline && <Timer deadline={deadline} onExpire={submit} />}
        </div>
        {testMode && (
          <nav aria-label={t("questionsNav")} className="lr-qnav no-print mt-4" data-testid="question-nav">
            {questions.map((x, i) => (
              <button key={x.id} type="button" onClick={() => void go(i)} aria-current={i === idx ? "step" : undefined} data-answered={isAnswered(x, responses[x.id]) || undefined}
                aria-label={t("questionAria", { n: i + 1, state: qState(x) })} title={t("questionAria", { n: i + 1, state: qState(x) })}>
                {i + 1}
                {flags.has(x.id) && <span className="lr-qnav-flag" />}
              </button>
            ))}
          </nav>
        )}
      </div>

      <div className="lr-session-main">
        <div>
          <div key={current.id} className={idx ? "lr-card-in" : "vx-fade"}>
            <QuestionView
              q={current} number={idx + 1} value={responses[current.id]} onChange={(v) => setResponses((m) => ({ ...m, [current.id]: v }))}
              result={testMode ? null : result} showFeedback={!testMode} instant={!testMode} keyboard busy={checking}
              onSubmit={testMode ? undefined : (v) => void check(v)} sourceLabel={sourceLabel}
              aside={testMode ? (
                <button type="button" onClick={() => setFlags((f) => { const n = new Set(f); if (n.has(current.id)) n.delete(current.id); else n.add(current.id); return n; })}
                  aria-pressed={flags.has(current.id)} data-testid="flag" className="chip -me-2.5">
                  <LearnGlyph name="flag" />{flags.has(current.id) ? t("flagged") : t("flag")}
                </button>
              ) : undefined}
              feedbackFooter={<Link href={chatHref({ q: t("helpPrompt", { question: current.prompt_md }), set: q.setId, mode: "explain" })} className="btn btn-ghost btn-sm -ms-2.5 text-text"><LearnGlyph name="tutor" className="size-4" />{t("askVixi")}</Link>}
            />
          </div>
        </div>
      </div>

      <div className="lr-session-bar">
        <div className="lr-session-bar-row">
          {testMode ? (
            <>
              <button type="button" className={pill("secondary", "lg")} onClick={() => void go(idx - 1)} disabled={idx === 0}><LearnGlyph name="back" className="size-4 rtl:-scale-x-100" />{t("previous")}</button>
              {last ? (
                <button type="button" className={cx(pill("primary", "lg"), "lr-grow")} onClick={async () => { await flush(); setPhase("review"); }} data-testid="to-review">{t("reviewSubmit")}</button>
              ) : (
                <button type="button" className={cx(pill("primary", "lg"), "lr-grow")} onClick={() => void go(idx + 1)} data-testid="next">{tc("next")}<LearnGlyph name="next" className="size-4 rtl:-scale-x-100" /></button>
              )}
            </>
          ) : (
            <>
              <span className="hidden items-center gap-1.5 text-xs text-faint-text md:flex">
                {current.kind === "mcq" ? <><Kbd>A</Kbd>–<Kbd>D</Kbd> {t("hintAnswer")}</> : current.kind === "truefalse" ? <><Kbd>T</Kbd>/<Kbd>F</Kbd> {t("hintAnswer")}</> : null}
                {result && <> · <Kbd>Enter</Kbd> {t("hintNext")}</>}
              </span>
              {result ? (
                <button type="button" className={cx(pill("primary", "lg"), "lr-grow vx-fade md:ms-auto")} onClick={() => void next()} disabled={finishing} data-testid="next">
                  {finishing && <Spinner className="size-4" />}{last ? t("seeResults") : tc("next")}{!last && <LearnGlyph name="next" className="size-4 rtl:-scale-x-100" />}
                </button>
              ) : (
                <button type="button" className={cx(pill("ghost", "lg"), "ms-auto")} onClick={() => (last ? void submit() : setIdx(idx + 1))} data-testid="skip">{t("skip")}</button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Shaped like the player: a title bar, a prompt and four choices. */
function PlayerSkeleton() {
  return (
    <LearnPage>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="mt-10 h-7 w-4/5" />
      <div className="mt-6 grid gap-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
    </LearnPage>
  );
}

function Timer({ deadline, onExpire }: { deadline: number; onExpire: () => void }) {
  const t = useT("app.learn.quiz.player");
  const [now, setNow] = useState(Date.now());
  const fired = useRef(false);
  const left = Math.max(0, Math.round((deadline - now) / 1000));
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  useEffect(() => { if (left === 0 && !fired.current) { fired.current = true; onExpire(); } }, [left, onExpire]);
  return (
    <span role="timer" aria-label={t("timerLeft", { time: clock(left) })} data-testid="timer" className={cx("badge shrink-0 tabular-nums", left <= 60 && "badge-danger")}>
      <LearnGlyph name="timer" className="size-3.5" />{clock(left)}
    </span>
  );
}

function Results({ quiz, questions, finish, results, back, retry, onReview, onRetryMissed, onRetake }: {
  quiz: Quiz; questions: QuizQuestion[]; finish: AttemptFinish; results: Record<string, AnswerReply>; back: React.ReactNode; retry: boolean;
  onReview: () => void; onRetryMissed: () => void; onRetake: () => void;
}) {
  const t = useT("app.learn.quiz.player");
  const tq = useT("app.learn.quiz");
  const tc = useT("app.common");
  const ratio = finish.max ? finish.score / finish.max : 0;
  const correct = questions.filter((x) => results[x.id]?.correct).length;
  const rows = topicRows(finish.byTopic);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const canRetryMissed = finish.missed.length > 0 && !retry;
  return (
    <LearnPage testid="quiz-results">
      {back}
      <div className="lr-result">
        {/* MASCOT HOOK: <Vixi state="done" /> from the Shell lane (components/brand/vixi.tsx) celebrates a pass; a low score gets the calm idle Vixi. */}
        <RingSlot ratio={ratio}><Vixi state={ratio >= 0.6 ? "done" : "idle"} size={72} shadow={false} /></RingSlot>
        <h1 className="lr-result-title tabular-nums" data-testid="results-percent">{Math.round(ratio * 100)}%</h1>
        <p className="lr-result-text text-text">{tq(`verdict.${verdictKey(ratio)}`)}</p>
        <p className="mt-1 text-fs-13 text-muted" data-testid="results-count">{retry ? `${t("titleMissed", { title: quiz.title })} · ` : ""}{t("resultsCount", { correct, total: questions.length, score: Math.round(finish.score * 10) / 10, max: finish.max })}</p>
        <div className="lr-result-actions">
          <button type="button" className={pill("ghost", "lg")} onClick={() => setConfirmLeave(true)} data-testid="retake">{t("retake")}</button>
          <button type="button" className={pill(canRetryMissed ? "secondary" : "primary", "lg")} onClick={onReview} data-testid="review-answers"><LearnGlyph name="eye" className="size-4" />{t("reviewAnswers")}</button>
          {canRetryMissed && <button type="button" className={pill("primary", "lg")} onClick={onRetryMissed} data-testid="retry-missed"><LearnGlyph name="retry" className="size-4" />{t("retryMissed", { count: finish.missed.length })}</button>}
        </div>
      </div>

      {rows.length > 0 && (
        <section className="page-section" aria-labelledby="topics-h">
          <h2 id="topics-h" className="section-title">{t("byTopic")}</h2>
          <ul className="group vx-stagger" data-testid="topic-rows">
            {rows.map((r) => (
              <li key={r.topic} className="group-row">
                <span className="min-w-0 flex-1">
                  <span className="group-title block truncate">{r.topic}</span>
                  <span className="group-detail block tabular-nums">{t("topicPoints", { score: r.score, max: r.max })}</span>
                </span>
                <StatusChip tone={r.status === "mastered" ? "mastered" : r.status === "needs" ? "needs" : "neutral"}>{r.status === "mastered" ? t("mastered") : r.status === "needs" ? t("needsWork") : t("gettingThere")}</StatusChip>
              </li>
            ))}
          </ul>
        </section>
      )}

      {finish.missed.length > 0 && (
        <div className="banner mt-6">
          <LearnGlyph name="cards" />
          <p className="banner-text">{t("makeCardsPrompt")}</p>
          <Link href={chatHref({ q: t("makeCardsChat", { title: quiz.title }), set: quiz.setId })} className={pill("secondary", "sm")}>{t("makeCards")}</Link>
        </div>
      )}
      <Modal open={confirmLeave} onClose={() => setConfirmLeave(false)} size="sm" title={t("retakeTitle")} description={t("retakeDescription")}
        footer={<><button type="button" className={pill("ghost")} onClick={() => setConfirmLeave(false)}>{tc("cancel")}</button><button type="button" className={pill("primary")} onClick={() => { setConfirmLeave(false); onRetake(); }} data-testid="confirm-retake">{t("retake")}</button></>} />
    </LearnPage>
  );
}

/** The score ring, drawn from 0 on mount, with the mascot inside. */
function RingSlot({ ratio, children }: { ratio: number; children: React.ReactNode }) {
  const [v, setV] = useState(0);
  useEffect(() => { const t = requestAnimationFrame(() => setV(ratio)); return () => cancelAnimationFrame(t); }, [ratio]);
  return <RingView value={v} label={children} tone={ratio >= 0.6 ? "accent" : "warn"} />;
}
