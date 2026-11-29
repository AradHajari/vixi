"use client";
// Print views (/app/learn/print/[kind]/[id]?key=0|1&print=1): quizzes and tests (name box, with or without the
// answer key), decks (two columns) and notes. "Export PDF" everywhere lands here; the browser saves the PDF.
import Link from "../../../platform/router";
import { useSearchParams } from "../../../platform/router";
import type { DeckDetail, Notes, Quiz, QuizQuestion, StudySetDetail } from "@hermes/protocol";
import { checkAnswer } from "@hermes/client/edu";
import { ErrorBox, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { faces } from "../cards/flip-card";
import { AnswerLines, LoadingRows, Markdown, NameBox, PrintView, letter, useEdu, useLoad } from "../ui";

export function PrintPage({ kind, id }: { kind: string; id: string }) {
  const t = useT("app.learn.print");
  const params = useSearchParams();
  const auto = params.get("print") === "1";
  const withKey = params.get("key") === "1";
  if (kind === "quiz" || kind === "test") return <QuizPrint id={id} withKey={withKey} auto={auto} test={kind === "test"} />;
  if (kind === "deck") return <DeckPrint id={id} auto={auto} />;
  if (kind === "notes") return <NotesPrint id={id} auto={auto} />;
  return <div className="p-8"><ErrorBox>{t("unsupported")}</ErrorBox></div>;
}

function Loading() {
  return <div className="mx-auto max-w-[860px] p-8"><LoadingRows rows={6} /></div>;
}

function QuizPrint({ id, withKey, auto, test }: { id: string; withKey: boolean; auto: boolean; test: boolean }) {
  const t = useT("app.learn.print");
  const c = useT("app.learn.ui.count");
  const edu = useEdu();
  const quiz = useLoad<Quiz>(`quiz:${id}:${withKey}`, () => edu.quiz(id, { key: withKey }));
  const q = quiz.data;
  if (quiz.error) return <div className="p-8"><ErrorBox onRetry={quiz.reload}>{quiz.error}</ErrorBox></div>;
  if (!q) return <Loading />;
  const keyShown = withKey && q.hasKey;
  const points = q.questions.reduce((t, x) => t + (x.points ?? 1), 0);
  const base = `/app/learn/print/${test ? "test" : "quiz"}/${id}`;
  return (
    <PrintView title={keyShown ? t("titleWithKey", { title: q.title }) : q.title} autoPrint={auto}
      subtitle={[c("question", { count: q.questions.length }), t("points", { count: points }), q.timeLimitSec ? t("minutes", { count: Math.round(q.timeLimitSec / 60) }) : null, q.examFormat].filter(Boolean).join(" · ")}
      toolbar={q.hasKey ? (
        <div role="radiogroup" aria-label={t("answerKey")} className="seg seg-hug" style={{ ["--n" as string]: 2, ["--i" as string]: withKey ? 1 : 0 }}>
          <span aria-hidden className="seg-thumb" />
          <Link href={base} role="radio" aria-checked={!withKey} className="seg-opt">{t("withoutKey")}</Link>
          <Link href={`${base}?key=1`} role="radio" aria-checked={withKey} className="seg-opt" data-testid="with-key">{t("withKey")}</Link>
        </div>
      ) : undefined}>
      {!keyShown && <NameBox />}
      <ol className="space-y-7" data-testid="print-questions">
        {q.questions.map((x, i) => <PrintQuestion key={x.id} q={x} n={i + 1} withKey={keyShown} />)}
      </ol>
    </PrintView>
  );
}

function PrintQuestion({ q, n, withKey }: { q: QuizQuestion; n: number; withKey: boolean }) {
  const t = useT("app.learn.print");
  const key = withKey ? checkAnswer(q, "").expected : undefined;
  const correct = new Set(withKey && q.answer !== undefined ? (Array.isArray(q.answer) ? q.answer : [q.answer]).map(String) : []);
  return (
    <li className="print-avoid-break" data-testid="print-question">
      <div className="flex gap-3">
        <span className="w-6 shrink-0 pt-0.5 text-end text-fs-15 font-semibold tabular-nums">{n}.</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 text-fs-15"><Markdown text={q.prompt_md} className="prose-hermes [&_p]:my-0" /></div>
            <span className="shrink-0 text-xs text-muted">{t("pts", { count: q.points ?? 1 })}</span>
          </div>
          <p className="mt-0.5 text-fs-11 uppercase tracking-wide text-faint-text">{t(`questionKinds.${q.kind}`)}</p>
          {(q.kind === "mcq" || q.kind === "multi") && (
            <ul className="mt-2.5 space-y-1.5">
              {q.choices?.map((c, i) => (
                <li key={c.id} className="flex items-start gap-2.5 text-fs-14">
                  <span className={cx("mt-0.5 flex size-5 shrink-0 items-center justify-center border-[1.5px] text-fs-11 font-semibold", q.kind === "multi" ? "rounded" : "rounded-full",
                    correct.has(c.id) ? "border-success bg-success text-white" : "border-text/70")}>{letter(i)}</span>
                  <span className="min-w-0"><Markdown text={c.md} className="prose-hermes [&_p]:my-0" /></span>
                </li>
              ))}
            </ul>
          )}
          {q.kind === "truefalse" && (
            <div className="mt-2.5 flex gap-6 text-fs-14">
              {(["True", "False"] as const).map((v) => (
                <span key={v} className="flex items-center gap-2">
                  <span className={cx("size-4 rounded-full border-[1.5px]", key === v ? "border-success bg-success" : "border-text/70")} />{t(v === "True" ? "true" : "false")}
                </span>
              ))}
            </div>
          )}
          {q.kind === "order" && (
            <ul className="mt-2.5 space-y-1.5">
              {q.choices?.map((c) => (
                <li key={c.id} className="flex items-center gap-2.5 text-fs-14">
                  <span className="flex h-6 w-8 shrink-0 items-center justify-center rounded border-[1.5px] border-text/70 text-xs font-semibold">
                    {withKey && Array.isArray(q.answer) ? q.answer.map(String).indexOf(c.id) + 1 : ""}
                  </span>
                  <Markdown text={c.md} className="prose-hermes [&_p]:my-0" />
                </li>
              ))}
            </ul>
          )}
          {(q.kind === "fill" || q.kind === "numeric" || q.kind === "math") && !withKey && <AnswerLines lines={q.kind === "math" ? 3 : 1} />}
          {q.kind === "short" && !withKey && <AnswerLines lines={5} />}
          {withKey && (key || q.explanation_md) && (
            <div className="mt-3 rounded-lg border border-success/40 bg-success-soft px-3 py-2 text-sm" data-testid="print-key">
              {key && q.kind !== "mcq" && q.kind !== "multi" && <p><span className="font-semibold">{t("answer")}{" "}</span><Markdown text={key} className="prose-hermes inline [&_p]:inline" /></p>}
              {q.kind === "short" && q.rubric_md && <p className="mt-1 text-muted"><span className="font-semibold text-text">{t("rubric")}{" "}</span>{q.rubric_md}</p>}
              {q.explanation_md && <div className="mt-1 text-muted"><Markdown text={q.explanation_md} className="prose-hermes [&_p]:my-0" /></div>}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function DeckPrint({ id, auto }: { id: string; auto: boolean }) {
  const t = useT("app.learn.print");
  const c = useT("app.learn.ui.count");
  const edu = useEdu();
  const deck = useLoad<DeckDetail>(`deck:${id}`, () => edu.deck(id));
  const d = deck.data;
  if (deck.error) return <div className="p-8"><ErrorBox onRetry={deck.reload}>{deck.error}</ErrorBox></div>;
  if (!d) return <Loading />;
  return (
    <PrintView title={d.title} subtitle={c("card", { count: d.cards.length })} autoPrint={auto}>
      <table className="w-full border-collapse text-fs-14" data-testid="print-cards">
        <thead><tr className="text-start text-fs-11 uppercase tracking-wide text-faint-text"><th className="w-8 pb-2" /><th className="pb-2 pe-4 text-start">{t("front")}</th><th className="pb-2 text-start">{t("back")}</th></tr></thead>
        <tbody>
          {d.cards.map((c, i) => {
            const f = faces(c);
            return (
              <tr key={c.id} className="print-avoid-break border-t border-border align-top">
                <td className="py-3 pe-2 text-xs tabular-nums text-faint-text">{i + 1}</td>
                <td className="py-3 pe-4 font-medium"><Markdown text={f.front} className="prose-hermes [&_p]:my-0" /></td>
                <td className="py-3"><Markdown text={f.back} className="prose-hermes [&_p]:my-0" /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </PrintView>
  );
}

function NotesPrint({ id, auto }: { id: string; auto: boolean }) {
  const t = useT("app.learn.print");
  const edu = useEdu();
  const notes = useLoad<Notes>(`notes:${id}`, () => edu.notes(id));
  const n = notes.data;
  const set = useLoad<StudySetDetail | null>(n ? `set:${n.setId}` : null, () => edu.set(n!.setId).catch(() => null));
  if (notes.error) return <div className="p-8"><ErrorBox onRetry={notes.reload}>{notes.error}</ErrorBox></div>;
  if (!n) return <Loading />;
  return (
    <PrintView title={n.title} subtitle={set.data?.title} autoPrint={auto}>
      <div data-testid="print-notes"><Markdown text={n.bodyMd} /></div>
      {n.citations.length > 0 && (
        <section className="mt-8 border-t border-border pt-4 text-sm">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint-text">{t("sources")}</h2>
          <ol className="list-decimal space-y-1 ps-5">
            {n.citations.map((c, i) => (
              <li key={i}>{set.data?.sources.find((s) => s.id === c.sourceId)?.title ?? t("source")}{c.page ? t("page", { page: c.page }) : ""}{c.quote ? ` — “${c.quote}”` : ""}</li>
            ))}
          </ol>
        </section>
      )}
    </PrintView>
  );
}
