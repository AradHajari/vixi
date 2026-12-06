"use client";
/**
 * Review one handwritten answer: Vixi's draft puts numbered pins on the page where it took marks off, each tied to a
 * rubric item. The teacher thinks one is wrong, writes a one-line note and presses "Regrade with AI"; Vixi takes a
 * second look, finds the check in the margin and removes that deduction. The teacher approves. Nothing is released.
 * A film on the shared timeline. Copy: demos.eduPlay.review.
 */
import { useRef } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { GoButton } from "../edu-kit";
import { useTimeline } from "../hooks";
import { Ico } from "../icons";
import { Person, HUES, Spinner, cx } from "../kit";
import { typed } from "../timeline";
import { Deduction, HandPage } from "./hand-page";
import { PlayWindow } from "./play-kit";

const T = { pin1: 900, pin2: 1600, focus: 3000, typeAt: 3600, regrade: 6000, back: 7600, approve: 9800, end: 13200 };

export function ReviewDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.review");
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: T.end });
  const t = tl.t;
  const regraded = t >= T.back;
  const note = s("note");
  const typedNote = typed(note, t, T.typeAt, 30);
  const score = regraded ? 4 : 3;

  return (
    <PlayWindow id="edu.review" innerRef={ref} label={s("label")} title={s("title")} pose="approve" className={cx("h-[560px]", className)}
      right={<button type="button" onClick={tl.toggle} hidden={tl.reduced} className="inline-flex size-7 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist)" aria-label={tl.playing ? s("pause") : s("play")}><Ico name={tl.playing ? "pause" : "play"} size={12} stroke={2.4} /></button>}>
      <div className="flex h-full flex-col" aria-hidden inert>
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3.5">
          <Person name={s("student")} hue={HUES.violet} size={24} />
          <p className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{s("student")} <span className="font-normal text-(--d-muted)">· {s("where")}</span></p>
          <span className="text-[13px] font-semibold tabular-nums dm-t" dir="ltr">{score}/5</span>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-3 @md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] @md:p-4">
          <HandPage compact question={s("question")} page={s("page")} className="h-[150px] @md:h-auto"
            pins={[{ n: 1, line: 2, on: t >= T.pin1, hot: t >= T.pin1 && t < T.focus }, { n: 2, line: 3, on: t >= T.pin2, hot: t >= T.focus && t < T.approve, struck: regraded }]} />
          <div className="flex min-h-0 flex-col gap-2">
            <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("draft")}</p>
            {t >= T.pin1 && <div className="dm-rise"><Deduction n={1} marks={s("minus", { n: 1 })} page={s("pageShort")} item={s("items.0")}>{s("d1")}</Deduction></div>}
            {t >= T.pin2 && (
              <div className="dm-rise">
                <Deduction n={2} marks={s("minus", { n: 1 })} page={s("pageShort")} item={s("items.1")} struck={regraded} hot={t >= T.focus && t < T.approve} note={regraded ? s("regradeNote") : undefined}>{s("d2")}</Deduction>
              </div>
            )}
            {t >= T.typeAt - 300 && (
              <div className={cx("dm-rise rounded-[12px] border bg-(--d-cloud) px-2.5 py-2 text-[12px] leading-[17px] dm-t", t < T.regrade ? "border-[color-mix(in_oklab,var(--d-iris)_35%,transparent)]" : "border-(--d-line)")}>
                <span className="text-(--d-muted)">{s("noteLabel")} </span>{t >= T.regrade ? note : typedNote}{t < T.regrade && <span className="dm-caret text-(--d-iris)" />}
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t border-(--d-line) px-3.5 py-2.5">
          <span className={cx("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium dm-t",
            t >= T.regrade && t < T.back ? "bg-(--d-iris-soft) text-(--d-iris-text)" : "bg-(--d-mist)", t >= T.regrade - 380 && t < T.regrade + 60 && "edu-tap")}>
            {t >= T.regrade && t < T.back ? <><Spinner size={11} />{s("regrading")}</> : <><Ico name="sparkle" size={12} />{s("regrade")}</>}
          </span>
          <span className="min-w-0 flex-1 truncate text-end text-[11.5px] text-(--d-muted)">{t >= T.approve ? s("notReleased") : s("total", { score, total: 5 })}</span>
          <GoButton t={t} at={T.approve} label={s("approve")} done={s("approved")} />
        </div>
      </div>
    </PlayWindow>
  );
}
