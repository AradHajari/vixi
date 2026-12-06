"use client";
import type { CSSProperties } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "@/components/demos/icons";
import { cx } from "@/components/demos/kit";
import { countUp, streamed } from "@/components/demos/timeline";
import { WorkDemo } from "./frame";

type QRow = { q: string; a?: string; src?: string; gap?: string };

const ROW_AT = (i: number) => 700 + i * 1050;
const TOTAL = 43;
const ANSWERED = 41;

/** (c) A security questionnaire fills itself row by row, each answer with its source; two gaps go to their owners. */
export function QuestionnaireDemo() {
  const tr = useT("teams.demo.questionnaire");
  const rows = tr.raw<QRow[]>("rows");
  const cols = tr.raw<string[]>("cols");
  const last = ROW_AT(rows.length - 1) + 900;
  const end = last + 6500;
  return (
    <WorkDemo
      id="questionnaire" title={tr("title")} summary={tr("summary")} duration={end}
      bar={<><Ico name="file" size={14} /><span className="truncate"><span className="text-(--d-ink)">{tr("file")}</span></span></>}
      bodyClassName="flex flex-col"
    >
      {(t) => {
        const done = countUp(t, ROW_AT(0), last, ANSWERED);
        const gaps = rows.filter((r, i) => r.gap && t >= ROW_AT(i)).length;
        return (
          <>
            <div className="flex min-h-[48px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-(--d-line) bg-(--d-paper) px-4 py-3 @3xl:px-6">
              <p className="text-[13px] font-semibold tabular-nums">{tr("progress", { done })}</p>
              <span className="relative h-1.5 w-28 overflow-hidden rounded-full bg-(--d-line)">
                <span className="wk-bar absolute inset-0 rounded-full bg-(--d-ink)" style={{ "--p": done / TOTAL } as CSSProperties} />
              </span>
              {gaps > 0 && <span className="dm-pop text-[12.5px] text-(--d-muted)">{tr("gaps", { count: gaps })}</span>}
            </div>
            <div className="bg-(--d-paper)">
              <div className="hidden grid-cols-[minmax(0,1.05fr)_minmax(0,1.3fr)_minmax(0,.7fr)] border-b border-(--d-line) bg-(--d-cloud) text-[11.5px] font-medium text-(--d-muted) @3xl:grid">
                {cols.map((c) => <p key={c} className="px-4 py-2 first:ps-6">{c}</p>)}
              </div>
              <ul>
                {rows.map((r, i) => {
                  const on = t >= ROW_AT(i);
                  return (
                    <li key={r.q} className="grid grid-cols-[minmax(0,1fr)] gap-1 border-b border-(--d-line) px-4 py-2.5 text-[13px] @3xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1.3fr)_minmax(0,.7fr)] @3xl:gap-0 @3xl:p-0">
                      <p className="truncate text-(--d-ink) @3xl:px-4 @3xl:py-2.5 @3xl:ps-6">{r.q}</p>
                      <div className={cx("min-w-0 @3xl:px-4 @3xl:py-2.5", !on && "opacity-0")}>
                        {r.gap ? (
                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,#f5a524_14%,transparent)] px-2 py-0.5 text-[12px] font-medium text-(--d-warn-text)">
                            <Ico name="user" size={12} className="shrink-0" /><span className="truncate">{tr("gap")} · {r.gap}</span>
                          </span>
                        ) : (
                          <p className="truncate text-(--d-muted)">{on ? streamed(r.a ?? "", t, ROW_AT(i), 22) : " "}</p>
                        )}
                      </div>
                      <div className={cx("hidden min-w-0 @3xl:block @3xl:px-4 @3xl:py-2.5", !(on && r.src && t >= ROW_AT(i) + 450) && "opacity-0")}>
                        {r.src && (
                          <span className="dm-pop inline-flex max-w-full items-center gap-1 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[11.5px] font-medium text-(--d-iris-text)">
                            <Ico name="doc" size={11} className="shrink-0" /><span className="truncate">{r.src}</span>
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        );
      }}
    </WorkDemo>
  );
}
