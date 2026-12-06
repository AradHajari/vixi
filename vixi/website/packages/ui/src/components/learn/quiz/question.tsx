"use client";
// One quiz question: prompt, the input for its kind, and (after checking) instant feedback with the explanation and
// its source quote. Used by the full-page player, timed tests, review and the inline chat quiz card.
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { QuizAnswerResult, QuizQuestion, QuizResponse } from "@hermes/protocol";
import { cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { Markdown } from "../../app/markdown";
import { LearnGlyph } from "../ui/glyphs";
import { letter } from "../ui/format";
import { choiceStates, initialResponse, tfValue, type ChoiceState } from "./logic";

export interface QuestionViewProps {
  q: QuizQuestion;
  /** 1-based number shown before the kind label. */
  number?: number;
  value: QuizResponse | undefined;
  onChange: (v: QuizResponse) => void;
  /** The check result: locks inputs and colours the choices. */
  result?: (QuizAnswerResult & { needsJudge?: boolean }) | null;
  /** Show the feedback panel (practice). Tests pass false until the review screen. */
  showFeedback?: boolean;
  /** Enter in a text field, or a pick when `instant` is on. Gets the value just chosen. */
  onSubmit?: (v: QuizResponse) => void;
  /** mcq / true-false: picking an answer checks it right away. */
  instant?: boolean;
  /** Listen for A–D / 1–4 / T, F on the document (one question on screen). */
  keyboard?: boolean;
  busy?: boolean;
  compact?: boolean;
  /** Extra controls in the label row (flag button). */
  aside?: ReactNode;
  /** Shown under the explanation ("Ask Vixi about this"). */
  feedbackFooter?: ReactNode;
  /** Source label for the quote ("Photosynthesis chapter.pdf"). */
  sourceLabel?: (sourceId: string) => string | undefined;
}

export function QuestionView(p: QuestionViewProps) {
  const { q, number, value, onChange, result, showFeedback = true, onSubmit, instant, keyboard, busy, compact, aside } = p;
  const t = useT("app.learn.quiz.question");
  const tk = useT("app.learn.quiz.kind");
  const locked = !!result || !!busy;
  const id = useId();
  const states = choiceStates(q, value, result && showFeedback ? result : null);

  const pick = (choiceId: string) => {
    if (locked) return;
    if (q.kind === "multi") {
      const cur = Array.isArray(value) ? value.map(String) : [];
      onChange(cur.includes(choiceId) ? cur.filter((x) => x !== choiceId) : [...cur, choiceId]);
      return;
    }
    onChange(choiceId);
    if (instant) onSubmit?.(choiceId);
  };
  const pickTf = (v: boolean) => {
    if (locked) return;
    onChange(v);
    if (instant) onSubmit?.(v);
  };

  // Keyboard: letters / numbers pick choices, T / F answer true-false. Ignored while typing.
  const latest = useRef({ pick, pickTf, q });
  latest.current = { pick, pickTf, q };
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (tg && (tg.closest("input, textarea, select, [contenteditable=true]")))) return;
      const { q: cq, pick: pk, pickTf: ptf } = latest.current;
      const k = e.key.toLowerCase();
      if (cq.kind === "truefalse") {
        if (k === "t" || k === "1") { e.preventDefault(); ptf(true); }
        if (k === "f" || k === "2") { e.preventDefault(); ptf(false); }
        return;
      }
      if ((cq.kind === "mcq" || cq.kind === "multi") && cq.choices) {
        const i = /^[1-9]$/.test(k) ? Number(k) - 1 : /^[a-z]$/.test(k) ? k.charCodeAt(0) - 97 : -1;
        if (i >= 0 && i < cq.choices.length) { e.preventDefault(); pk(cq.choices[i]!.id); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [keyboard]);

  return (
    <div data-testid="question" data-kind={q.kind} data-qid={q.id} data-state={result ? (result.correct ? "correct" : "wrong") : "open"}>
      <div className="mb-2 flex min-h-6 items-center justify-between gap-3">
        <p className="text-fs-13 font-medium text-muted">
          {number !== undefined && <span className="tabular-nums">{number}. </span>}{tk(q.kind)}
          {q.points !== 1 && <span> · {t("points", { points: q.points })}</span>}
        </p>
        {aside}
      </div>
      <div id={`${id}-prompt`} className={cx("font-semibold tracking-tight", compact ? "text-fs-15 leading-[22px]" : "font-display text-fs-20 leading-[28px] sm:text-fs-24 sm:leading-[32px]")}>
        <Markdown text={q.prompt_md} className="prose-hermes [&_p]:my-0" />
      </div>

      <div className={cx(compact ? "mt-3" : "mt-6")}>
        {(q.kind === "mcq" || q.kind === "multi") && (
          <div role={q.kind === "mcq" ? "radiogroup" : "group"} aria-labelledby={`${id}-prompt`} className="grid gap-2">
            {q.choices?.map((c, i) => {
              const st = states[c.id] ?? "idle";
              const checked = st === "selected" || (Array.isArray(value) ? value.map(String).includes(c.id) : String(value) === c.id);
              return (
                <button
                  key={c.id} type="button" role={q.kind === "mcq" ? "radio" : "checkbox"} aria-checked={checked} disabled={locked && st === "idle"}
                  onClick={() => pick(c.id)} data-choice={c.id} data-state={st}
                  className={cx("lr-choice", locked && "cursor-default")}
                >
                  <span className="lr-choice-mark" data-multi={q.kind === "multi" || undefined}>
                    {st === "correct" || st === "missed" ? <LearnGlyph name="check" /> : st === "wrong" ? <LearnGlyph name="x" /> : letter(i)}
                  </span>
                  <span className="min-w-0 flex-1"><Markdown text={c.md} className="prose-hermes [&_p]:my-0" /></span>
                </button>
              );
            })}
          </div>
        )}

        {q.kind === "truefalse" && (
          <div role="radiogroup" aria-labelledby={`${id}-prompt`} className="grid grid-cols-2 gap-2">
            {[true, false].map((v) => {
              const picked = tfValue(value) === v;
              const key = v ? (q.answer !== undefined ? String(q.answer) === "true" || q.answer === true : result?.expected === "True") : (q.answer !== undefined ? String(q.answer) === "false" || q.answer === false : result?.expected === "False");
              const st: ChoiceState = !(result && showFeedback) ? (picked ? "selected" : "idle") : picked ? (result.correct ? "correct" : "wrong") : key ? "missed" : "idle";
              return (
                <button key={String(v)} type="button" role="radio" aria-checked={picked} onClick={() => pickTf(v)} disabled={locked && st === "idle"} data-choice={String(v)} data-state={st}
                  className={cx("lr-choice justify-center font-medium", locked && "cursor-default")}>
                  {(st === "correct" || st === "missed") && <LearnGlyph name="check" className="size-4 text-success-text" />}
                  {st === "wrong" && <LearnGlyph name="x" className="size-4 text-danger-text" />}
                  {v ? t("true") : t("false")}
                </button>
              );
            })}
          </div>
        )}

        {(q.kind === "fill" || q.kind === "numeric" || q.kind === "math") && (
          <form onSubmit={(e) => { e.preventDefault(); if (!locked && typeof value === "string" && value.trim()) onSubmit?.(value); }} className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <input
                aria-labelledby={`${id}-prompt`} aria-label={q.kind === "math" ? t("answerMath") : t("answer")} data-testid="answer-input"
                className={cx("input", q.kind === "math" && "font-mono", q.unit && "pe-14")} aria-invalid={result && showFeedback && !result.correct ? true : undefined}
                value={typeof value === "string" ? value : value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value)} readOnly={locked}
                inputMode={q.kind === "numeric" ? "decimal" : "text"} autoComplete="off" autoCapitalize="off" spellCheck={false}
                placeholder={q.kind === "math" ? t("mathPlaceholder", { a: "4t + 3", b: "\\frac{1}{2}x^2" }) : q.kind === "numeric" ? (q.unit ? t("numberUnitPlaceholder", { unit: q.unit }) : t("numberPlaceholder")) : t("typeAnswer")}
              />
              {q.unit && <span className="pointer-events-none absolute inset-y-0 end-3.5 flex items-center text-sm text-muted">{q.unit}</span>}
            </div>
            {onSubmit && !result && <button type="submit" className="btn btn-secondary btn-lg" disabled={locked || !(typeof value === "string" && value.trim())}>{t("check")}</button>}
          </form>
        )}

        {q.kind === "short" && (
          <div className="flex flex-col gap-2">
            <textarea aria-labelledby={`${id}-prompt`} aria-label={t("answer")} data-testid="answer-input" rows={compact ? 3 : 4}
              className="textarea resize-y" aria-invalid={result && showFeedback && !result.correct ? true : undefined}
              value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} readOnly={locked} placeholder={t("writeSentences")} />
            {onSubmit && !result && (
              <button type="button" className="btn btn-secondary self-end" disabled={locked || !(typeof value === "string" && value.trim())} onClick={() => typeof value === "string" && onSubmit(value)}>{t("check")}</button>
            )}
          </div>
        )}

        {q.kind === "order" && <OrderInput q={q} value={value} onChange={onChange} locked={locked} result={result && showFeedback ? result : null} />}

        {(q.kind === "multi" || q.kind === "order") && onSubmit && !result && (
          <div className="mt-3 flex justify-end">
            <button type="button" className="btn btn-secondary" disabled={locked || !Array.isArray(value) || !value.length} onClick={() => value !== undefined && onSubmit(value)}>{t("check")}</button>
          </div>
        )}
      </div>

      {showFeedback && <Feedback q={q} result={result ?? null} footer={p.feedbackFooter} sourceLabel={p.sourceLabel} compact={compact} reveal={!compact} />}
    </div>
  );
}

function OrderInput({ q, value, onChange, locked, result }: { q: QuizQuestion; value: QuizResponse | undefined; onChange: (v: QuizResponse) => void; locked: boolean; result: QuizAnswerResult | null }) {
  const t = useT("app.learn.quiz.question");
  const ids = Array.isArray(value) && value.length ? value.map(String) : ((initialResponse(q) as string[] | undefined) ?? []);
  useEffect(() => { if (!Array.isArray(value) || !value.length) onChange(ids); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const key = Array.isArray(q.answer) ? q.answer.map(String) : null;
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (locked || j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <ol className="grid gap-2" aria-label={t("order")}>
      {ids.map((cid, i) => {
        const c = q.choices?.find((x) => x.id === cid);
        const ok = result ? (key ? key[i] === cid : result.correct) : null;
        return (
          <li key={cid} data-choice={cid} className="lr-choice" data-state={ok === null ? "order" : ok ? "correct" : "wrong"}>
            <span className="lr-choice-mark tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1"><Markdown text={c?.md ?? cid} className="prose-hermes [&_p]:my-0" /></span>
            {!locked && (
              <span className="flex shrink-0">
                <button type="button" className="icon-btn" aria-label={t("moveUp", { item: c?.md ?? cid })} title={t("moveUp", { item: c?.md ?? cid })} disabled={i === 0} onClick={() => move(i, -1)}><LearnGlyph name="up" /></button>
                <button type="button" className="icon-btn" aria-label={t("moveDown", { item: c?.md ?? cid })} title={t("moveDown", { item: c?.md ?? cid })} disabled={i === ids.length - 1} onClick={() => move(i, 1)}><LearnGlyph name="down" /></button>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Correct / not quite + the answer, explanation and source quote. The box is laid out at full height from its first
 * frame and rises in (`vx-rise`); nothing around it clips, so a long explanation or quote is never cut off. The
 * `aria-live` region is always mounted so screen readers announce the result when it arrives.
 */
export function Feedback({ q, result, footer, sourceLabel, compact, reveal = !compact }: {
  q: QuizQuestion; result: (QuizAnswerResult & { needsJudge?: boolean }) | null; footer?: ReactNode; sourceLabel?: (id: string) => string | undefined; compact?: boolean;
  /** Scroll the feedback into view when it opens (full-screen player). Off in the chat card, which owns its scroll. */
  reveal?: boolean;
}) {
  const t = useT("app.learn.quiz.question");
  const ref = useRef<HTMLDivElement>(null);
  const quote = q.source?.quote;
  const where = q.source ? [sourceLabel?.(q.source.sourceId), q.source.page ? t("page", { page: q.source.page }) : null].filter(Boolean).join(", ") : "";
  const partial = result && !result.correct && result.score > 0;
  const open = !!result;
  useEffect(() => {
    if (!open || !reveal) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [open, reveal]);
  return (
    <div aria-live="polite">
      {result && (
        <div ref={ref} data-testid="feedback" data-correct={result.correct} className="lr-feedback vx-rise" data-tone={result.correct ? "correct" : partial ? "partial" : "wrong"}>
          <p className="lr-feedback-title">
            <LearnGlyph name={result.correct ? "check" : partial ? "target" : "x"} className="size-4" />
            {result.correct ? t("correct") : partial ? t("partlyRight", { score: result.score, max: result.max }) : t("notQuite")}
          </p>
          {!result.correct && result.expected && q.kind !== "mcq" && q.kind !== "truefalse" && (
            <p className="mt-1.5"><span className="text-muted">{t("answerLabel")} </span><span className="font-medium" data-testid="expected"><MathInline text={result.expected} /></span></p>
          )}
          {result.feedback_md && <div className="mt-1.5 text-muted"><Markdown text={result.feedback_md} className="prose-hermes [&_p]:my-0" /></div>}
          {result.explanation_md && <div className="mt-2"><Markdown text={result.explanation_md} /></div>}
          {quote && (
            <figure className="mt-3 border-s-2 border-border-strong ps-3" data-testid="source-quote">
              <blockquote className="italic text-muted">“{quote}”</blockquote>
              {where && <figcaption className="mt-1 text-xs text-faint-text">{where}</figcaption>}
            </figure>
          )}
          {footer && <div className="mt-3">{footer}</div>}
        </div>
      )}
    </div>
  );
}

/** Renders a short answer that may contain $math$ inline. */
function MathInline({ text }: { text: string }) {
  return <Markdown text={text} className="prose-hermes inline [&_p]:inline [&_p]:my-0" />;
}
