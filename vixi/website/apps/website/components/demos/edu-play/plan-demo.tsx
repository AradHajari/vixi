"use client";
/**
 * Study plan to calendar: the student gives the exam date. Vixi reads the syllabus for the topics, checks Google
 * Calendar for classes and free time, and lays out sessions around them; after the student's OK it writes them to the
 * calendar. Film on the shared timeline. Copy: demos.eduPlay.plan.
 */
import { useRef } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { ActionCard, GoButton } from "../edu-kit";
import { useTimeline } from "../hooks";
import { AppTile, Ico } from "../icons";
import { StepPill, cx } from "../kit";
import { Ask, PlayWindow, Says } from "./play-kit";

const T = { ask: 300, s1: 1400, s1d: 2500, s2: 2600, s2d: 3600, week: 3800, plan: 4400, card: 7600, add: 10200, after: 10800, end: 15000 };
/** [day 0–6, kind]: classes already on the calendar, then the new study sessions. */
const EVENTS: Array<{ day: number; kind: "class" | "study" }> = [
  { day: 0, kind: "class" }, { day: 2, kind: "class" }, { day: 4, kind: "class" }, { day: 1, kind: "class" },
  { day: 0, kind: "study" }, { day: 1, kind: "study" }, { day: 3, kind: "study" }, { day: 5, kind: "study" }, { day: 6, kind: "study" },
];

export function PlanDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.plan");
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: T.end });
  const t = tl.t;
  const added = t >= T.add;
  return (
    <PlayWindow id="edu.plan" innerRef={ref} label={s("label")} title={s("title")} pose="calendar" className={cx("h-[560px]", className)}
      right={<button type="button" onClick={tl.toggle} hidden={tl.reduced} className="inline-flex size-7 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist)" aria-label={tl.playing ? s("pause") : s("play")}><Ico name={tl.playing ? "pause" : "play"} size={12} stroke={2.4} /></button>}>
      <div className="flex h-full flex-col justify-end gap-2.5 overflow-hidden px-3.5 pb-3.5 pt-4 @md:px-5" aria-hidden inert>
        <Ask t={t} at={T.ask}>{s("ask")}</Ask>
        {t >= T.s1 && (
          <ul className="flex flex-wrap gap-1.5">
            <StepPill t={t} s={{ running: s("reading"), label: s("read"), at: T.s1, done: T.s1d }} />
            {t >= T.s2 && <StepPill t={t} s={{ running: s("checking"), label: s("checked"), at: T.s2, done: T.s2d }} />}
          </ul>
        )}
        {t >= T.week && (
          <div className="dm-rise rounded-[16px] border border-(--d-line) bg-(--d-paper) p-2.5">
            <p className="mb-2 flex items-center justify-between text-[11.5px] text-(--d-muted)"><span>{s("week")}</span><span>{s("exam")}</span></p>
            <div className="grid grid-cols-7 gap-1">
              {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                <div key={d} className="flex min-w-0 flex-col gap-1">
                  <span className="text-center text-[10.5px] font-medium text-(--d-muted)">{s(`days.${d}`)}</span>
                  {EVENTS.map((e, i) => {
                    if (e.day !== d) return null;
                    if (e.kind === "class") return <span key={i} className="truncate rounded-[6px] bg-(--d-mist) px-1 py-1 text-center text-[9.5px] leading-tight text-(--d-muted)">{s(`classes.${i}`)}</span>;
                    const study = i - 4;
                    const at = T.plan + study * 450;
                    return (
                      <span key={i} className={cx("flex min-w-0 flex-col rounded-[6px] px-1 py-1 text-center leading-tight dm-t", t >= at ? "opacity-100" : "translate-y-1 opacity-0", added ? "bg-[var(--tint-notes,#f3ecff)] text-[var(--tone-notes,#7a5cd6)]" : "border border-dashed border-[color-mix(in_oklab,var(--tone-notes,#7a5cd6)_50%,transparent)] text-[var(--tone-notes,#7a5cd6)]")}>
                        <span className="hyphens-auto break-words text-[9.5px] font-semibold">{s(`sessions.${study}.topic`)}</span>
                        <span className="truncate text-[9px] opacity-80">{s(`sessions.${study}.time`)}</span>
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}
        {t >= T.card && (
          <div className="dm-rise">
            <ActionCard icon={<AppTile app="calendar" size={30} />} title={s("card.title")} sub={s("card.sub")}
              rows={[[s("card.time"), s("card.timeValue")], [s("card.remind"), s("card.remindValue")]]}
              action={<GoButton t={t} at={T.add} label={s("card.action")} done={s("card.done")} />} />
          </div>
        )}
        <Says t={t} at={T.after} text={s("after")} />
      </div>
    </PlayWindow>
  );
}
