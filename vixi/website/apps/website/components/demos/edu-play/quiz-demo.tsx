"use client";
/**
 * Inline quiz in chat: you ask to be quizzed on a chapter, Vixi puts a quiz card in the thread. Pick an answer and it
 * marks it at once (green for right; red plus the right one in green when wrong), then opens a two-sentence explanation
 * with the line from your textbook and its page. Two questions, then a one-line summary.
 * Copy: demos.eduPlay.quiz.
 */
import { useEffect, useRef, useState } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { SourceQuote } from "../edu-kit";
import { Ico } from "../icons";
import { cx } from "../kit";
import { Ask, PlayWindow, Says, TryHint, usePlayIntro } from "./play-kit";

const T = { ask: 300, say: 1300, card: 2700, end: 3400 };
const CORRECT = [1, 0] as const;
const LETTERS = ["A", "B", "C", "D"];

export function QuizDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.quiz");
  const { ref, tl } = usePlayIntro(T.end);
  const t = tl.t;
  const [q, setQ] = useState(0);
  const [picks, setPicks] = useState<Array<number | null>>([null, null]);
  const pick = picks[q];
  const answered = pick !== null;
  const right = answered && pick === CORRECT[q];
  const done = q === 1 && answered;
  const score = picks.filter((p, i) => p === CORRECT[i]).length;
  const choose = (i: number) => { if (!answered) setPicks((p) => p.map((x, k) => (k === q ? i : x))); };
  const restart = () => { setQ(0); setPicks([null, null]); };
  // keep the newest part of the thread in view (the explanation, the next question, the summary)
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const id = setTimeout(() => el.scrollTo({ top: answered ? el.scrollHeight : 0, behavior: "smooth" }), answered ? 300 : 0);
    return () => clearTimeout(id);
  }, [answered, q]);

  return (
    <PlayWindow id="edu.quiz" innerRef={ref} label={s("label")} title={s("title")} pose="read" className={cx("h-[560px]", className)}>
      <div ref={scroller} className="flex h-full flex-col gap-3 overflow-y-auto px-3.5 pb-3.5 pt-4 @md:px-5">
        <Ask t={t} at={T.ask}>{s("ask")}</Ask>
        <Says t={t} at={T.say} text={s("intro")} />
        {t >= T.card && (
          <section aria-label={s("cardLabel")} className="dm-rise rounded-[18px] border border-(--d-line) bg-(--d-paper) p-3.5 shadow-[var(--d-raise)]">
            <p className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-(--d-muted)">
              <span>{s("progress", { n: q + 1, total: 2 })}</span>
              <span className="truncate">{s("set")}</span>
            </p>
            <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-(--d-mist)"><div className="h-full rounded-full bg-(--d-iris) dm-t" style={{ width: `${((q + (answered ? 1 : 0)) / 2) * 100}%` }} /></div>
            <p key={q} className="ep-deal mt-3 text-[15px] font-semibold leading-snug" id={`quiz-q${q}`}>{s(`q.${q}.question`)}</p>
            <ul className="mt-3 flex flex-col gap-1.5" role="list" aria-labelledby={`quiz-q${q}`}>
              {[0, 1, 2, 3].map((i) => {
                const isRight = i === CORRECT[q];
                const state = !answered ? "idle" : isRight ? "right" : i === pick ? "wrong" : "dim";
                return (
                  <li key={`${q}-${i}`}>
                    <button
                      type="button" onClick={() => choose(i)} disabled={answered} data-testid={`quiz-option-${i}`}
                      aria-pressed={pick === i}
                      className={cx("flex min-h-[42px] w-full items-center gap-2.5 rounded-[14px] border px-2.5 py-1.5 text-start text-[13.5px] leading-snug dm-t",
                        state === "idle" && "border-(--d-line) hover:border-[color-mix(in_oklab,var(--d-iris)_45%,var(--d-line))] hover:bg-(--d-cloud)",
                        state === "right" && "border-transparent bg-(--d-success-soft) text-(--d-success-text)",
                        state === "wrong" && "ep-shake border-transparent bg-(--d-danger-soft) text-(--d-danger-text)",
                        state === "dim" && "border-(--d-line) text-(--d-muted)")}
                    >
                      <span className={cx("inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold",
                        state === "right" ? "bg-(--d-success) text-white" : state === "wrong" ? "bg-(--d-danger) text-white" : "bg-(--d-mist) text-(--d-ink)")}>
                        {state === "right" ? <Ico name="check" size={12} stroke={2.6} /> : state === "wrong" ? <Ico name="x" size={12} stroke={2.6} /> : LETTERS[i]}
                      </span>
                      <span className="min-w-0 flex-1">{s(`q.${q}.options.${i}`)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="ep-reveal" data-open={answered}>
              <div>
                <div className="pt-3" aria-live="polite">
                  {answered && (
                    <>
                      <p className={cx("text-[13px] font-semibold", right ? "text-(--d-success-text)" : "text-(--d-danger-text)")} data-testid="quiz-verdict">{right ? s("right") : s("wrong")}</p>
                      <p className="mt-1 text-[13px] leading-[19px]">{s(`q.${q}.why`)}</p>
                      <SourceQuote source={s(`q.${q}.source`)} className="mt-2">{s(`q.${q}.quote`)}</SourceQuote>
                      <div className="mt-3 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-(--d-iris-text)"><Ico name="bubble" size={12} />{s("askAbout")}</span>
                        {q === 0
                          ? <button type="button" onClick={() => setQ(1)} className="inline-flex h-8 items-center rounded-full bg-(--d-ink) px-3.5 text-[12.5px] font-medium text-(--d-on-ink)" data-testid="quiz-next">{s("next")}</button>
                          : <button type="button" onClick={restart} className="inline-flex h-8 items-center rounded-full bg-(--d-mist) px-3.5 text-[12.5px] font-medium">{s("again")}</button>}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
            {!answered && <div className="mt-3"><TryHint>{s("try")}</TryHint></div>}
          </section>
        )}
        {done && <p className="dm-rise text-[13px] leading-[19px] text-(--d-muted)" data-testid="quiz-summary">{s(score === 2 ? "summaryAll" : "summary", { score, total: 2 })}</p>}
      </div>
    </PlayWindow>
  );
}
