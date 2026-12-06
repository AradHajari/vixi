"use client";
import type { CSSProperties, ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "@/components/demos/icons";
import { ActButton, HUES, Person, cx } from "@/components/demos/kit";
import { WorkDemo } from "./frame";

type Event = { time: string; what: string; who: string };
type Shot = "mail" | "bills" | "bill" | "ask" | "paid";

/** The screenshot shown for each event, in order (copy: teams.demo.audit.events). */
const SHOTS: Shot[] = ["mail", "bills", "bill", "ask", "ask", "paid"];
const START = 900;
const EACH = 1900;

function Bar({ w, className }: { w: string; className?: string }) {
  return <span className={cx("block h-2 rounded-full bg-(--d-line)", className)} style={{ width: w }} />;
}

function Still({ shot, idx, tr }: { shot: Shot; idx: number; tr: ReturnType<typeof useT> }) {
  const wrap = (children: ReactNode) => <div className="flex h-full flex-col justify-center p-5 @3xl:p-7">{children}</div>;
  switch (shot) {
    case "mail":
      return wrap(
        <div className="rounded-[14px] border border-(--d-line) bg-(--d-paper) p-4">
          <p className="text-[12px] text-(--d-muted)" dir="ltr">{tr("mailFrom")}</p>
          <p className="mt-1 text-[14px] font-semibold">{tr("mailSubject")}</p>
          <div className="mt-3 space-y-1.5"><Bar w="92%" /><Bar w="78%" /><Bar w="55%" /></div>
          <span className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-(--d-mist) px-2 py-1 text-[11.5px] font-medium"><Ico name="file" size={12} />D-2207.pdf</span>
        </div>,
      );
    case "bills":
      return wrap(
        <div className="rounded-[14px] border border-(--d-line) bg-(--d-paper) p-4">
          <p className="text-[13px] font-semibold">{tr("billsTitle")}</p>
          <div className="mt-3 divide-y divide-(--d-line)">
            {["70%", "52%", "64%"].map((w, i) => <div key={i} className="flex items-center gap-3 py-2.5"><Bar w={w} /><Bar w="18%" className="ms-auto" /></div>)}
          </div>
        </div>,
      );
    case "bill":
      return wrap(
        <div className="rounded-[14px] border border-(--d-line) bg-(--d-paper) p-4">
          {[[tr("vendorLabel"), tr("billVendor")], [tr("amountLabel"), tr("billAmount")]].map(([k, v]) => (
            <div key={k} className="mb-2.5">
              <p className="text-[11px] text-(--d-muted)">{k}</p>
              <p className="mt-0.5 rounded-lg border border-(--d-line) px-2.5 py-1.5 text-[13px] font-medium tabular-nums">{v}</p>
            </div>
          ))}
          <span className="dm-btn dm-btn-go mt-1 h-8 px-3.5 text-[12.5px]">{tr("billSave")}</span>
        </div>,
      );
    case "ask":
      return wrap(
        <div className="rounded-[14px] border border-(--d-line) bg-(--d-paper) p-4">
          <div className="flex items-center gap-2.5">
            <Person name={tr("approver")} hue={HUES.peach} size={28} />
            <div className="leading-tight">
              <p className="text-[13px] font-semibold">{tr("askTitle")}</p>
              <p className={cx("text-[12px]", idx >= 4 ? "text-(--d-success-text)" : "text-(--d-muted)")}>{idx >= 4 ? tr("askApproved") : tr("askLine")}</p>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <ActButton t={0} tone="two" className={cx(idx >= 4 && "opacity-40")}>{tr("decline")}</ActButton>
            <ActButton t={0} className={cx(idx >= 4 && "opacity-40")}>{tr("approve")}</ActButton>
          </div>
        </div>,
      );
    case "paid":
      return wrap(
        <div className="flex flex-col items-center rounded-[14px] border border-(--d-line) bg-(--d-paper) p-5 text-center">
          <span className="inline-flex size-10 items-center justify-center rounded-full bg-(--d-success) text-white"><Ico name="check" size={20} stroke={2.6} /></span>
          <p className="mt-3 text-[14px] font-semibold">{tr("paidLine")}</p>
          <p className="mt-0.5 text-[12.5px] text-(--d-muted) tabular-nums">{tr("paidAmount")}</p>
        </div>,
      );
  }
}

/** (e) Audit replay: a teammate's run, step by step, each with its screenshot and whose access it used. */
export function AuditDemo() {
  const tr = useT("teams.demo.audit");
  const events = tr.raw<Event[]>("events");
  const end = START + EACH * events.length + 4500;
  return (
    <WorkDemo
      id="audit" title={tr("title")} summary={tr("summary")} duration={end}
      bar={<><Ico name="clock" size={14} /><span className="truncate text-(--d-ink)">{tr("run")}</span></>}
      bodyClassName="grid h-[640px] grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_250px] @3xl:h-[500px] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @3xl:grid-rows-1"
    >
      {(t) => {
        const idx = Math.max(0, Math.min(events.length - 1, Math.floor((t - START) / EACH)));
        const p = Math.min(1, Math.max(0, (t - START) / (EACH * events.length)));
        return (
          <>
            <div className="flex min-h-0 flex-col border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e">
              <ol className="min-h-0 flex-1 overflow-hidden px-2 py-3 @3xl:px-3 @3xl:py-4">
                {events.map((e, i) => {
                  const active = i === idx && t >= START;
                  const past = i < idx || (i === idx && t >= START);
                  const behalf = i === events.length - 1;
                  return (
                    <li key={i} className={cx("flex items-start gap-3 rounded-[12px] px-3 py-2 dm-t", active && "bg-(--d-mist)")}>
                      <span className="w-10 shrink-0 pt-px text-[12px] tabular-nums text-(--d-muted)">{e.time}</span>
                      <span className={cx("mt-[5px] size-2 shrink-0 rounded-full dm-t", past ? "bg-(--d-ink)" : "bg-(--d-line)")} />
                      <div className="min-w-0 flex-1 leading-tight">
                        <p className={cx("truncate text-[13px] dm-t", past ? "text-(--d-ink)" : "text-(--d-muted)", active && "font-semibold")}>{e.what}</p>
                        <p className={cx("mt-0.5 truncate text-[11.5px]", behalf && past ? "font-medium text-(--d-iris-text)" : "text-(--d-muted)")}>{e.who}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
              <div className="flex shrink-0 items-center gap-3 border-t border-(--d-line) px-4 py-3">
                <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-(--d-line)">
                  <span className="wk-bar absolute inset-0 rounded-full bg-(--d-ink)" style={{ "--p": p } as CSSProperties} />
                </span>
                <ActButton t={t} tone="two" className="!h-7 !text-[12px]"><Ico name="archive" size={13} />{tr("export")}</ActButton>
              </div>
            </div>
            <div className="relative min-h-0 bg-(--d-mist)">
              <p className="absolute start-4 top-3 z-10 flex items-center gap-1.5 text-[11.5px] font-medium text-(--d-muted)"><Ico name="eye" size={13} />{tr("shotLabel")} · {events[idx]?.time}</p>
              {SHOTS.map((s, i) => i === idx && (
                <div key={i} className="wk-shot dm-fade absolute inset-0 pt-6"><Still shot={s} idx={idx} tr={tr} /></div>
              ))}
            </div>
          </>
        );
      }}
    </WorkDemo>
  );
}
