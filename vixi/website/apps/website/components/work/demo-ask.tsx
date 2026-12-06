"use client";
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { TavixMark } from "@vixi/ui/components/brand/logo";
import { ChatScroll } from "@/components/demos/chat-scroll";
import { AppTile, Ico } from "@/components/demos/icons";
import { ActButton, HUES, Person, cx } from "@/components/demos/kit";
import { PhoneFrame } from "@/components/demos/phone";
import { streamed } from "@/components/demos/timeline";
import { WorkDemo } from "./frame";

const T = {
  q1: 500, search1: 1300, a1: 2300, conflict: 4300, src0: 4700, src1: 5000,
  q2: 7200, search2: 8000, a2: 8900, req: 10500, reqPress: 11800,
  notif: 12500, approve: 14600, approved: 14800, final: 15400, end: 21000,
};

type Source = { name: string; owner: string; updated: string };

function Row({ who, hue, time, bot, children }: { who: string; hue?: string; time: string; bot?: boolean; children: ReactNode }) {
  return (
    <div data-ci className="dm-rise flex gap-2.5">
      {bot ? (
        <span className="wk-bot inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] [--logo-ink:currentColor]"><TavixMark size={15} /></span>
      ) : (
        <Person name={who} hue={hue ?? HUES.sky} size={32} className="!rounded-[9px]" />
      )}
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-1.5 text-[13.5px] leading-tight">
          <span className="font-semibold">{who}</span>
          {bot && <span className="rounded-[4px] bg-(--d-mist) px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-(--d-muted)">App</span>}
          <span className="text-[11.5px] text-(--d-muted) tabular-nums">{time}</span>
        </p>
        <div className="mt-0.5 text-[14px] leading-[21px]">{children}</div>
      </div>
    </div>
  );
}

function Searching({ label }: { label: string }) {
  return <p className="dm-shimmer text-[13px]">{label}</p>;
}

/** (a) Ask the company: a cited answer with source chips, then a need-to-know access request Priya approves on her phone. */
export function AskDemo() {
  const tr = useT("teams.demo.ask");
  const sources = tr.raw<Source[]>("sources");
  const a1 = tr("a1");
  const a2 = tr("a2");
  return (
    <WorkDemo
      id="ask" title={tr("title")} summary={tr("summary")} duration={T.end}
      bar={<><AppTile app="slack" size={20} /><span className="truncate"><span className="text-(--d-ink)">{tr("app")}</span> · {tr("channel")}</span></>}
      bodyClassName="grid h-[600px] grid-cols-[minmax(0,1fr)] @3xl:h-[540px] @3xl:grid-cols-[minmax(0,1fr)_300px]"
    >
      {(t) => (
        <>
          <div className="flex min-h-0 flex-col bg-(--d-paper)">
            <ChatScroll frame={t} className="gap-5 px-4 pb-5 pt-8 @3xl:px-6">
              {t >= T.q1 && <Row who={tr("q1Name")} hue={HUES.sky} time="10:41">{tr("q1")}</Row>}
              {t >= T.search1 && (
                <Row who={tr("tuti")} time="10:41" bot>
                  {t < T.a1 ? <Searching label={tr("searching")} /> : (
                    <div className="space-y-2.5">
                      <p>{streamed(a1, t, T.a1, 14)}</p>
                      {t >= T.conflict && <p data-ci className="dm-rise flex items-start gap-1.5 text-[13px] leading-[19px] text-(--d-muted)"><Ico name="clock" size={14} className="mt-[2px] shrink-0" />{tr("conflict")}</p>}
                      <div className="flex flex-wrap gap-2">
                        {sources.map((s, i) => t >= (i ? T.src1 : T.src0) && (
                          <span key={s.name} className="dm-pop inline-flex max-w-full items-center gap-2 rounded-[12px] border border-(--d-line) bg-(--d-cloud) py-1.5 ps-2 pe-3">
                            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-(--d-mist) text-(--d-muted)"><Ico name="doc" size={14} /></span>
                            <span className="min-w-0 leading-tight">
                              <span className="block truncate text-[12.5px] font-semibold">{s.name}</span>
                              <span className="block truncate text-[11px] text-(--d-muted)">{s.owner} · {s.updated}</span>
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </Row>
              )}
              {t >= T.q2 && <Row who={tr("q1Name")} hue={HUES.sky} time="10:44">{tr("q2")}</Row>}
              {t >= T.search2 && (
                <Row who={tr("tuti")} time="10:44" bot>
                  {t < T.a2 ? <Searching label={tr("searching")} /> : (
                    <div className="space-y-2.5">
                      <p className="flex items-start gap-1.5"><Ico name="lock" size={15} className="mt-[3px] shrink-0 text-(--d-muted)" /><span>{streamed(a2, t, T.a2, 14)}</span></p>
                      {t >= T.req && (
                        <div className="dm-stack">
                          <span className={cx("inline-flex", t >= T.reqPress && "is-gone")}><ActButton t={t} at={T.reqPress} tone="ink">{tr("request")}</ActButton></span>
                          <p className={cx("flex h-8 items-center gap-1.5 text-[13px] font-medium text-(--d-muted)", t < T.reqPress && "is-off")}>
                            <Ico name="send" size={13} className="rotate-90 rtl:-rotate-90" />{tr("requested")}
                          </p>
                        </div>
                      )}
                      {t >= T.final && (
                        <p data-ci className="dm-rise flex items-center gap-1.5 text-[13px] font-medium text-(--d-success-text)"><Ico name="check" size={14} stroke={2.4} />{tr("approved")}</p>
                      )}
                    </div>
                  )}
                </Row>
              )}
            </ChatScroll>
          </div>
          <div className="relative hidden items-center justify-center border-s border-(--d-line) bg-(--d-mist) @3xl:flex">
            <p className="absolute top-4 text-[11.5px] font-medium text-(--d-muted)">{tr("app2")}</p>
            <PhoneFrame width={212} screenClassName="bg-[linear-gradient(170deg,#e9e7ff,#f6f1ea)]">
              <div className="px-2.5 pt-[18cqw]">
                <p className="text-center font-display text-[17cqw] font-semibold leading-none tracking-[-0.03em] text-[#0b0b10]/85 tabular-nums">10:45</p>
                {t >= T.notif && (
                  <div className="dm-sheet mt-[10cqw] rounded-[16px] bg-white/85 p-2.5 text-[#0b0b10] shadow-[0_6px_20px_-8px_rgba(20,15,60,.35)] backdrop-blur">
                    <p className="flex items-center gap-1.5 text-[10px] font-medium text-[#6e6e73]">
                      <span className="inline-flex size-4 items-center justify-center rounded-[5px] bg-[#0b0b10] text-white [--logo-ink:currentColor]"><TavixMark size={9} /></span>
                      Vixi AI
                    </p>
                    <p className="mt-1.5 text-[11.5px] font-semibold leading-[15px]">{tr("approvalTitle")}</p>
                    <p className="mt-0.5 text-[10.5px] leading-[14px] text-[#6e6e73]">{tr("approvalSub")}</p>
                    <div className="dm-stack mt-2">
                      <div className={cx("grid grid-cols-2 gap-1.5", t >= T.approved && "is-gone")}>
                        <ActButton t={t} tone="two" className="!h-7 !px-2 !text-[11px] !bg-[#f0f0f3] !text-[#0b0b10]">{tr("decline")}</ActButton>
                        <ActButton t={t} at={T.approve} className="!h-7 !px-2 !text-[11px]">{tr("approve")}</ActButton>
                      </div>
                      <p className={cx("flex h-7 items-center gap-1 text-[11px] font-medium text-[#10804b]", t < T.approved && "is-off")}><Ico name="check" size={12} stroke={2.6} />{tr("approvedShort")}</p>
                    </div>
                  </div>
                )}
              </div>
            </PhoneFrame>
          </div>
        </>
      )}
    </WorkDemo>
  );
}
