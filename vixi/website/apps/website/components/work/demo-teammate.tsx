"use client";
import { useT } from "@vixi/ui/components/i18n/provider";
import { TavixMark } from "@vixi/ui/components/brand/logo";
import { AppTile, Ico } from "@/components/demos/icons";
import { ActButton, HUES, Person, StepGlyph, StepsStrip, cx, stepIcon } from "@/components/demos/kit";
import { PhoneFrame } from "@/components/demos/phone";
import { WorkDemo, StepDot } from "./frame";

type Step = { running: string; done: string };
type Bill = { vendor: string; bill: string; due: string; amount: string };

const STEPS = [[1200, 2300], [2500, 3500], [3700, 4800], [5000, 6100], [6300, 7400]] as const;
const T = { req: 300, rows: [4800, 6100, 7400], notif: 7900, approve: 10300, paid: 10500, reply: 11100, end: 17500 };

/** (b) An AI teammate: Penny enters invoices from finance@ in QuickBooks, then asks Dana to approve the $1,240 payment on her phone. */
export function TeammateDemo() {
  const tr = useT("teams.demo.teammate");
  const steps = tr.raw<Step[]>("steps");
  const rows = tr.raw<Bill[]>("rows");
  const cols = tr.raw<string[]>("cols");
  const phoneRows = tr.raw<Array<[string, string]>>("phoneRows");
  return (
    <WorkDemo
      id="teammate" title={tr("title")} summary={tr("summary")} duration={T.end}
      bar={<><Person name={tr("name")} hue={HUES.violet} size={20} /><span className="truncate"><span className="text-(--d-ink)">{tr("name")}</span> · {tr("role")}</span></>}
      bodyClassName="grid h-[560px] grid-cols-[minmax(0,1fr)] @3xl:h-[540px] @3xl:grid-cols-[minmax(0,1fr)_300px]"
    >
      {(t) => {
        const paid = t >= T.paid;
        return (
          <>
            <div className="flex min-h-0 flex-col gap-4 bg-(--d-mist) p-4 @3xl:p-6">
              {/* The request and Penny's steps */}
              <div className="rounded-[18px] border border-(--d-line) bg-(--d-paper) p-4">
                <div className={cx("flex items-start gap-2.5", t < T.req && "opacity-0")}>
                  <Person name={tr("from")} hue={HUES.peach} size={28} className="!rounded-[8px]" />
                  <div className="min-w-0 leading-tight">
                    <p className="text-[12px] text-(--d-muted)"><span className="font-semibold text-(--d-ink)">{tr("from")}</span> · <span className="inline-flex translate-y-[2px]"><AppTile app="slack" size={14} /></span> #finance</p>
                    <p className="mt-1 text-[14px]">{tr("request")}</p>
                  </div>
                </div>
                <ul className="mt-4 space-y-2 border-t border-(--d-line) pt-4">
                  {t >= T.reply
                    ? <li className="list-none"><StepsStrip steps={steps.map((s) => ({ running: s.running, label: s.done, at: 0, done: 0 }))} /></li>
                    : steps.map((s, i) => t >= STEPS[i][0] && (
                      <li key={i} className={cx("dm-rise flex w-full items-center gap-2.5 text-[13px] font-medium", t >= STEPS[i][1] ? "text-(--d-success-text)" : "text-(--d-ink)")}>
                        <StepGlyph name={stepIcon(s.done)} />
                        <span className="min-w-0 flex-1 truncate">{t >= STEPS[i][1] ? s.done : s.running}</span>
                        <StepDot done={t >= STEPS[i][1]} />
                      </li>
                    ))}
                  {t >= T.reply && <li className="dm-rise pt-1 text-[13.5px] leading-[20px]">{tr("reply")}</li>}
                </ul>
              </div>
              {/* The browser: QuickBooks bills */}
              <div className="min-h-0 flex-1 overflow-hidden rounded-[18px] border border-(--d-line) bg-(--d-paper) shadow-(--d-raise)">
                <div className="flex h-9 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-3">
                  <Ico name="globe" size={13} className="text-(--d-muted)" />
                  <span className="truncate text-[12px] font-medium text-(--d-muted)">{tr("browser")}</span>
                </div>
                <table className="w-full table-fixed text-start text-[12.5px]">
                  <thead>
                    <tr className="border-b border-(--d-line) text-(--d-muted)">
                      {cols.map((c, i) => <th key={c} scope="col" className={cx("px-3 py-2 font-medium", i === 1 && "hidden @md:table-cell", i === 3 ? "text-end" : "text-start")}>{c}</th>)}
                      <th className="w-[88px]" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const on = t >= T.rows[i];
                      const waiting = i === 2 && !paid;
                      return (
                        <tr key={r.bill} className={cx("border-b border-(--d-line) last:border-0 dm-t", on ? "opacity-100" : "opacity-0")}>
                          <td className="truncate px-3 py-2.5 font-medium">{r.vendor}</td>
                          <td className="hidden truncate px-3 py-2.5 text-(--d-muted) @md:table-cell">{r.bill}</td>
                          <td className="truncate px-3 py-2.5 text-(--d-muted)">{r.due}</td>
                          <td className="px-3 py-2.5 text-end font-medium tabular-nums">{r.amount}</td>
                          <td className="pe-3 text-end">
                            <span className={cx("inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium",
                              waiting ? "bg-[color-mix(in_oklab,#f5a524_14%,transparent)] text-(--d-warn-text)" : "bg-(--d-success-soft) text-(--d-success-text)")}>
                              {i === 2 ? (paid ? tr("paid") : tr("waiting")) : tr("entered")}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {/* Dana's phone */}
            <div className="hidden items-center justify-center border-s border-(--d-line) bg-(--d-paper) @3xl:flex">
              <PhoneFrame width={220}>
                <div className="flex h-full flex-col px-3 pb-[10cqw] pt-[4cqw]">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold"><span className="wk-bot inline-flex size-[18px] items-center justify-center rounded-[5px] [--logo-ink:currentColor]"><TavixMark size={10} /></span>{tr("phoneApp")}</p>
                  {t >= T.notif && (
                    <div className="dm-sheet mt-auto rounded-[18px] border border-(--d-line) bg-(--d-paper) p-3 shadow-(--d-raise)">
                      <p className="text-[11.5px] font-semibold leading-[15px]">{tr("phoneTitle")}</p>
                      <p className="mt-1 font-display text-[24px] font-semibold tracking-[-0.03em] tabular-nums">{tr("phoneAmount")}</p>
                      <dl className="mt-1.5 divide-y divide-(--d-line) text-[10.5px]">
                        {phoneRows.map(([k, v]) => <div key={k} className="flex justify-between gap-2 py-1"><dt className="text-(--d-muted)">{k}</dt><dd className="truncate font-medium">{v}</dd></div>)}
                      </dl>
                      <div className="dm-stack mt-2.5">
                        <div className={cx("grid gap-1.5", paid && "is-gone")}>
                          <ActButton t={t} at={T.approve} className="!h-8 !text-[11.5px]"><Ico name="face" size={13} />{tr("phoneApprove")}</ActButton>
                          <ActButton t={t} tone="two" className="!h-7 !text-[11px]">{tr("phoneDecline")}</ActButton>
                        </div>
                        <p className={cx("flex items-center gap-1 self-start text-[11px] font-medium text-(--d-success-text)", !paid && "is-off")}><Ico name="check" size={12} stroke={2.6} />{tr("phoneDone")}</p>
                      </div>
                    </div>
                  )}
                </div>
              </PhoneFrame>
            </div>
          </>
        );
      }}
    </WorkDemo>
  );
}
