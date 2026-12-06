"use client";
import { useRef, useState } from "react";
import { Mascot } from "@/components/brand/mascot";
import { Icon } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";
import { Check } from "./chat";
import { useDemoClock } from "./clock";
import { Tag } from "./panes";
import "./demos.css";

type Line = [kind: "tool" | "out" | "ok" | "say" | "link", text: string];
type Card = { kind: string; question: string; rows: Array<[string, string]>; done: string };
export type CodingStrings = {
  label: string;
  tabs: [string, string, string];
  approvals: { pr: Card; opened: string; merge: Card; checks: string; merged: string; into: string; answer: string };
  agents: { claude: { title: string; sub: string; lines: Line[] }; codex: { title: string; sub: string; lines: Line[] } };
  driven: string;
  follow: { label: string; text: string };
  compare: { title: string; cols: Array<{ name: string; tests: string; diff: string; note: string; pick?: boolean }>; testsLabel: string; diffLabel: string; pick: string; why: string };
  pr: { title: string; num: string; sub: string; chips: string[] };
  composer: string;
  play: string;
  pause: string;
  approve: string;
  tabsLabel: string;
};

const LINE_MS = 520;

function ApprovalCard({ card, approved, pressing, ok }: { card: Card; approved: boolean; pressing: boolean; ok: string }) {
  return (
    <div className="dm-rise rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-3">
      <p className="truncate px-0.5 text-[12.5px] text-(--d-muted)"><span className="font-semibold text-ink">{card.kind}</span> · {card.question}</p>
      <dl className="mt-1.5">
        {card.rows.map(([k, v], i) => (
          <div key={k} className={cx("flex items-center justify-between gap-3 px-0.5 py-2 text-[13px]", i > 0 && "border-t border-(--d-line)")}><dt className="text-(--d-muted)">{k}</dt><dd className="text-ink">{v}</dd></div>
        ))}
      </dl>
      <div className="mt-1.5 grid h-8 [&>*]:[grid-area:1/1]">
        <p className={cx("flex items-center gap-1.5 px-0.5 text-[13px] font-medium text-(--d-success-text) dm-t", !approved && "opacity-0")}><Check />{card.done}</p>
        {!approved && <p className="flex justify-end"><span className={cx("inline-flex h-8 items-center rounded-full bg-(--d-go) px-3.5 text-[13px] font-medium text-white dm-t", pressing && "scale-95")}>{ok}</span></p>}
      </div>
    </div>
  );
}

function Terminal({ agent, t, driven, follow }: { agent: { title: string; sub: string; lines: Line[] }; t: number; driven: string; follow?: { label: string; text: string } }) {
  return (
    <div className="dm-term flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-term-line) px-4">
        <span className="inline-flex size-6 items-center justify-center rounded-[7px] bg-white/10 text-white"><Icon name="terminal" className="size-3.5" /></span>
        <p className="min-w-0 flex-1 truncate text-[13px]"><span className="font-semibold text-white">{agent.title}</span><span className="text-white/55"> · {agent.sub}</span></p>
        <span className="hidden rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] text-white/70 @lg:inline">{driven}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-4 py-3 font-mono text-[12.5px] leading-[21px] @3xl:justify-start">
        {follow && (
          <div className="mb-2.5 shrink-0 rounded-[10px] border border-(--d-term-line) px-3 py-2 font-sans">
            <p className="text-[11px] uppercase tracking-[0.06em] text-white/45">{follow.label}</p>
            <p className="mt-0.5 text-[13px] text-white/85">{follow.text}</p>
          </div>
        )}
        {agent.lines.map(([k, text], i) => t >= 600 + i * LINE_MS && (
          <p key={i} className={cx("dm-fade shrink-0 truncate", k === "tool" && "text-white", k === "out" && "ps-4 text-white/45", k === "ok" && "ps-4 text-[#5fe3b0]", k === "link" && "ps-4 text-[#7cc8ff]", k === "say" && "font-sans text-white/85")}>
            {k === "tool" && <span className="me-2 text-[#5fe3b0]">●</span>}
            {k === "say" && <span className="me-2 text-white/60">●</span>}
            {(k === "out" || k === "link" || k === "ok") && <span className="me-1.5 text-white/30">⎿</span>}
            {text}
          </p>
        ))}
      </div>
    </div>
  );
}

/**
 * The home page coding window: Vixi drives your Claude Code or Codex. Segmented control (Claude Code / Codex /
 * Compare), the approvals on the left, the agent's terminal and the pull request on the right.
 */
export function CodingWindow({ s }: { s: CodingStrings }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState(0);
  const agent = tab === 1 ? s.agents.codex : s.agents.claude;
  const linesEnd = 600 + agent.lines.length * LINE_MS;
  const prAt = 600 + 6 * LINE_MS; // after the "pr create" line
  const duration = tab === 2 ? 2600 : linesEnd + 400;
  const clock = useDemoClock(ref, duration, 4800);
  const t = clock.t;
  const prApproved = t >= prAt;
  const mergeAt = linesEnd - 600;
  const merged = tab === 0 ? t >= linesEnd : prApproved;

  return (
    <div ref={ref} className="dm @container w-full">
      <div className="dm-card flex h-[720px] flex-col @3xl:h-[580px]" role="group" aria-roledescription="demo" aria-label={s.label}>
        <div className="relative flex h-14 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="hidden gap-1.5 @md:flex" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}</span>
          <div className="mx-auto flex rounded-full bg-(--d-mist) p-1 ring-1 ring-(--d-line)" role="tablist" aria-label={s.tabsLabel}>
            {s.tabs.map((label, i) => (
              <button key={label} type="button" role="tab" aria-selected={tab === i} onClick={() => setTab(i)}
                className={cx("inline-flex h-9 min-w-11 items-center rounded-full px-3 text-[13px] font-medium transition-colors @md:px-4", tab === i ? "bg-(--d-paper) text-ink shadow-[0_1px_3px_rgb(0_0_0/0.1)]" : "text-(--d-muted) hover:text-ink")}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" onClick={clock.toggle} hidden={clock.reduced} aria-label={clock.playing ? s.pause : s.play}
            className="-me-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-ink">
            <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>{clock.playing ? <path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" /> : <path d="M4.5 2.8v10.4L13 8z" />}</svg>
          </button>
        </div>

        <div aria-hidden inert className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[300px_minmax(0,1fr)] @3xl:grid-cols-[minmax(300px,36%)_minmax(0,1fr)] @3xl:grid-rows-1">
          {/* Approvals */}
          <div className="flex min-h-0 flex-col border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e">
            <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-hidden px-4 pt-5 @3xl:justify-start [&>*]:shrink-0">
              <p className="flex items-center gap-2 text-[12.5px] font-medium text-(--d-muted)"><Mascot pose="code" size={28} className="size-7 object-contain" />Vixi</p>
              {tab === 2 ? (
                <>
                  <ApprovalCard ok={s.approve} card={s.approvals.pr} approved={t >= 1800} pressing={t >= 1450} />
                  {t >= 2100 && <p className="dm-rise text-[14px] leading-[21px] text-ink">{s.compare.why}</p>}
                </>
              ) : (
                <>
                  <ApprovalCard ok={s.approve} card={s.approvals.pr} approved={prApproved} pressing={t >= prAt - 350} />
                  {prApproved && <p className="dm-fade flex items-center gap-1.5 text-[12.5px] font-medium text-(--d-success-text)"><Check className="size-3" />{s.approvals.opened}</p>}
                  {tab === 0 && t >= mergeAt - 900 && <ApprovalCard ok={s.approve} card={s.approvals.merge} approved={t >= mergeAt} pressing={t >= mergeAt - 350} />}
                  {tab === 0 && merged && <p className="dm-rise text-[14px] leading-[21px] text-ink">{s.approvals.answer}</p>}
                </>
              )}
            </div>
            <div className="m-4 mt-2 flex h-11 shrink-0 items-center rounded-full bg-(--d-mist) px-4 text-[14px] text-(--d-muted) ring-1 ring-(--d-line)">{s.composer}</div>
          </div>

          {/* Work */}
          {tab === 2 ? (
            <div className="flex min-h-0 flex-col gap-3 overflow-hidden bg-(--d-mist) p-4">
              <p className="text-[13.5px] font-semibold text-ink">{s.compare.title}</p>
              <div className="grid grid-cols-2 gap-3">
                {s.compare.cols.map((c, i) => t >= 300 + i * 400 && (
                  <div key={c.name} className={cx("dm-rise rounded-[16px] bg-(--d-paper) p-4", c.pick && t >= 1100 && "dm-sel")}>
                    <p className="flex items-center justify-between gap-2 text-[14px] font-semibold text-ink">{c.name}{c.pick && t >= 1100 && <Tag tone="iris" className="dm-fade">{s.compare.pick}</Tag>}</p>
                    <dl className="mt-3 grid gap-2 text-[13px]">
                      <div className="flex justify-between"><dt className="text-(--d-muted)">{s.compare.testsLabel}</dt><dd className="text-(--d-success-text)">{c.tests}</dd></div>
                      <div className="flex justify-between"><dt className="text-(--d-muted)">{s.compare.diffLabel}</dt><dd className="font-mono text-ink">{c.diff}</dd></div>
                    </dl>
                    <p className="mt-3 text-[12.5px] text-(--d-muted)">{c.note}</p>
                  </div>
                ))}
              </div>
              {t >= 1800 && <PrCard pr={s.pr} merged={false} />}
            </div>
          ) : (
            <div className="flex min-h-0 flex-col">
              <Terminal agent={agent} t={t} driven={s.driven} follow={tab === 0 && t >= 300 ? s.follow : undefined} />
              {prApproved && <div className="dm-term px-3 pb-3"><PrCard pr={s.pr} merged={merged && tab === 0} /></div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PrCard({ pr, merged }: { pr: CodingStrings["pr"]; merged: boolean }) {
  return (
    <div className="dm-rise rounded-[16px] bg-(--d-paper) p-3.5 text-ink ring-1 ring-(--d-line)">
      <p className="flex items-center gap-2 text-[13.5px]"><Icon name="branch" className="size-4 text-(--d-iris-text)" /><span className="truncate font-semibold">{pr.title}</span><span className="text-(--d-muted)">{pr.num}</span></p>
      <p className="mt-0.5 truncate ps-6 text-[12px] text-(--d-muted)">{pr.sub}</p>
      <p className="mt-2.5 flex flex-wrap gap-1.5 ps-6">
        <Tag tone="success">{pr.chips[0]}</Tag>
        {merged && <Tag tone="iris" className="dm-fade">{pr.chips[1]}</Tag>}
      </p>
    </div>
  );
}
