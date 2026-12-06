"use client";
/**
 * Classroom and Canvas through the teacher's own login: their courses load with each assignment's submissions; an
 * approved quiz goes back as grades. The film loads two courses, then sends Quiz 3.2's grades back: each row moves from
 * "Approved" to "Returned", and the feedback is posted as a private comment. Film on the shared timeline.
 * Copy: demos.eduPlay.lms.
 */
import { useRef } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { GoButton } from "../edu-kit";
import { useTimeline } from "../hooks";
import { Ico } from "../icons";
import { Chip, HUES, Person, Spinner, cx } from "../kit";
import { countUp } from "../timeline";
import { PlayWindow } from "./play-kit";

const T = { sync0: 500, sync1: 1300, synced: 2600, quiz: 3200, release: 5600, post: 6000, posted: 9000, end: 13000 };
const ROWS = [
  { hue: HUES.violet, score: "4/5" }, { hue: HUES.sky, score: "5/5" }, { hue: HUES.mint, score: "3/5" },
  { hue: HUES.peach, score: "5/5" }, { hue: HUES.rose, score: "4/5" },
];

function LmsTile({ kind }: { kind: "classroom" | "canvas" }) {
  return (
    <span aria-hidden className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] text-white", kind === "classroom" ? "bg-[#1e8e4e]" : "bg-[#d64027]")}>
      {kind === "classroom"
        ? <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="12" rx="1.6" /><circle cx="12" cy="10" r="1.8" /><path d="M8.5 15c.8-1.6 2-2.4 3.5-2.4s2.7.8 3.5 2.4M8 20h8" /></svg>
        : <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.4" /></svg>}
    </span>
  );
}

export function LmsDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.lms");
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: T.end });
  const t = tl.t;
  const posted = countUp(t, T.post, T.posted, 28);
  return (
    <PlayWindow id="edu.lms" innerRef={ref} label={s("label")} title={s("title")} pose="branch" className={cx("h-[560px]", className)}
      right={<button type="button" onClick={tl.toggle} hidden={tl.reduced} className="inline-flex size-7 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist)" aria-label={tl.playing ? s("pause") : s("play")}><Ico name={tl.playing ? "pause" : "play"} size={12} stroke={2.4} /></button>}>
      <div className="flex h-full flex-col gap-3 overflow-hidden p-3.5 @md:p-5" aria-hidden inert>
        <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-(--d-muted)">{s("classes")}</p>
        {(["classroom", "canvas"] as const).map((k, i) => {
          const at = i === 0 ? T.sync0 : T.sync1;
          const ok = t >= at + 1100;
          return (
            <div key={k} className={cx("flex items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) px-3 py-2.5 dm-t", t >= at ? "opacity-100" : "translate-y-1 opacity-0")}>
              <LmsTile kind={k} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[13px] font-semibold">{s(`class${i}.name`)}</p>
                <p className="truncate text-[11.5px] text-(--d-muted)">{s(`class${i}.from`)}</p>
              </div>
              {ok ? <Chip tone="success" className="dm-pop"><Ico name="check" size={10} stroke={2.6} />{s("students", { n: i === 0 ? 28 : 31 })}</Chip> : <Chip><Spinner size={10} />{s("syncing")}</Chip>}
            </div>
          );
        })}
        {t >= T.quiz && (
          <div className="dm-rise flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px] border border-(--d-line) bg-(--d-paper)">
            <div className="flex items-center gap-2 border-b border-(--d-line) px-3 py-2">
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[13px] font-semibold">{s("quiz")}</p>
                <p className="truncate text-[11.5px] text-(--d-muted)">{s("quizSub")}</p>
              </div>
              <GoButton t={t} at={T.release} label={s("release")} done={s("released")} />
            </div>
            <ul className="min-h-0 flex-1 overflow-hidden">
              {ROWS.map((r, i) => {
                const back = t >= T.post + 350 + i * 420;
                return (
                  <li key={i} className="flex items-center gap-2.5 border-b border-(--d-line) px-3 py-[7px] text-[12.5px] last:border-0">
                    <Person name={s(`names.${i}`)} hue={r.hue} size={20} />
                    <span className="min-w-0 flex-1 truncate">{s(`names.${i}`)}</span>
                    <span className="w-9 text-end font-semibold tabular-nums" dir="ltr">{r.score}</span>
                    <span className="flex w-[92px] justify-end">{back ? <Chip tone="success" className="dm-pop">{s("returned")}</Chip> : <Chip>{s("approved")}</Chip>}</span>
                  </li>
                );
              })}
            </ul>
            <p className="flex items-center justify-between gap-2 border-t border-(--d-line) px-3 py-2 text-[11.5px] text-(--d-muted)">
              <span className="truncate">{t >= T.posted ? s("comment") : s("more", { n: 23 })}</span>
              <span className="shrink-0 tabular-nums">{t >= T.post ? s("posted", { n: posted, total: 28 }) : ""}</span>
            </p>
          </div>
        )}
      </div>
    </PlayWindow>
  );
}
