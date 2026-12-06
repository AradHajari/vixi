"use client";
/**
 * A student's handwritten answer as a scanned page, with numbered deduction pins where Vixi took marks off, and the
 * deduction cards that go with the pins (page, marks, rubric item, explanation). Shared by the review demo and the
 * batch-grading film. The maths is the same in every language, so it is not in the messages.
 */
import type { ReactNode } from "react";
import { Ico } from "../icons";
import { cx } from "../kit";

import { HAND_LINES, MARGIN_CHECK } from "./logic";

export type Pin = { n: number; line: number; on: boolean; struck?: boolean; hot?: boolean };

/** The page. `pins` sit at the end of their line (line 3 = the margin). `question` is the printed question. */
export function HandPage({ question, page, pins, className, compact }: { question: string; page: string; pins: Pin[]; className?: string; compact?: boolean }) {
  return (
    <div className={cx("ep-paper relative overflow-hidden rounded-[10px] border border-black/5 shadow-[0_8px_22px_-14px_rgba(0,0,0,.35)]", compact ? "p-3" : "p-4", className)} dir="ltr">
      <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-[#23314f]/50">{page}</p>
      <p className={cx("mt-1 font-semibold leading-snug text-[#23314f]", compact ? "text-[11.5px]" : "text-[12.5px]")} dir="auto">{question}</p>
      <div className={cx("ep-hand relative mt-2 flex flex-col", compact ? "gap-1 text-[15px]" : "gap-1.5 text-[17px]")}>
        {HAND_LINES.map((l, i) => (
          <span key={i} className="relative block w-fit -rotate-[0.6deg] leading-[1.25]" style={{ marginInlineStart: `${i * 6}px` }}>
            {l}
            {pins.filter((p) => p.line === i && p.on).map((p) => <PinDot key={p.n} p={p} />)}
          </span>
        ))}
      </div>
      {/* the student's check, squeezed into the margin */}
      <span className={cx("ep-hand absolute end-8 rotate-[-4deg] text-[#23314f]/75", compact ? "bottom-2 text-[11.5px]" : "bottom-3 text-[13px]")}>
        {MARGIN_CHECK}
        {pins.filter((p) => p.line === 3 && p.on).map((p) => <PinDot key={p.n} p={p} />)}
      </span>
    </div>
  );
}

function PinDot({ p }: { p: Pin }) {
  return (
    <span className={cx("dm-pop absolute -end-6 top-0 inline-flex size-[18px] items-center justify-center rounded-full font-sans text-[10.5px] font-bold text-white dm-t",
      p.struck ? "bg-(--d-muted) opacity-60" : "bg-[var(--tone-grade,#c4553a)]", p.hot && "ring-4 ring-[color-mix(in_oklab,var(--tone-grade,#c4553a)_30%,transparent)]")}>
      {p.n}
    </span>
  );
}

/** One deduction: pin number, page, marks, rubric item and the explanation. `struck` = removed after a regrade. */
export function Deduction({ n, marks, page, item, children, struck, hot, note }: {
  n: number; marks: string; page: string; item: string; children: ReactNode; struck?: boolean; hot?: boolean; note?: ReactNode;
}) {
  return (
    <div className={cx("rounded-[14px] border p-2.5 dm-t", hot ? "border-[color-mix(in_oklab,var(--tone-grade,#c4553a)_45%,transparent)] bg-[color-mix(in_oklab,var(--tone-grade,#c4553a)_7%,var(--d-paper))]" : "border-(--d-line) bg-(--d-paper)", struck && "opacity-70")}>
      <div className="flex items-center gap-2 text-[11.5px]">
        <span className={cx("inline-flex size-[18px] shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold text-white", struck ? "bg-(--d-muted)" : "bg-[var(--tone-grade,#c4553a)]")}>{n}</span>
        <span className={cx("font-semibold tabular-nums", struck && "line-through")}>{marks}</span>
        <span className="text-(--d-muted)">· {page}</span>
        <span className="ms-auto truncate rounded-full bg-(--d-mist) px-2 py-px text-[10.5px] text-(--d-muted)">{item}</span>
      </div>
      <p className={cx("mt-1.5 text-[12px] leading-[17px]", struck && "text-(--d-muted) line-through decoration-(--d-muted)/60")}>{children}</p>
      {note && <p className="dm-rise mt-1.5 flex items-start gap-1 text-[11.5px] leading-[16px] text-(--d-iris-text)"><Ico name="sparkle" size={11} className="mt-[3px] shrink-0" />{note}</p>}
    </div>
  );
}
