"use client";
/**
 * Round 6 building blocks for the coding films (code.a/b/c, github.a/b/c): every stage of the job is a visible
 * surface (the Slack message, the ticket, the terminal, the diff, the checks, the PR, the Slack reply). The films
 * switch between them with `Layer`, a full-cover pane that fades in and out with the film clock.
 * Copy: demos.code.slack / demos.code.stage (shared), the rest comes in as props from each film's own namespace.
 */
import type { ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { AppTile, Ico, type AppKey } from "../icons";
import { Chip, HUES, Person, Spinner, TutiFigure, cx } from "../kit";
import { ChannelSurface, Mention } from "./surfaces";

/* ---------- layers ---------- */

/** A full-cover pane over a surface that is visible between `from` and `to` (until the end when omitted). */
export function Layer({ t, from, to, children }: { t: number; from: number; to?: number; children: ReactNode }) {
  const shown = t >= from && (to === undefined || t < to);
  return (
    <div aria-hidden={!shown} inert={!shown} data-layer={shown ? "on" : "off"} className={cx("absolute inset-0 z-10 dm-t", shown ? "opacity-100" : "pointer-events-none opacity-0")}>
      {children}
    </div>
  );
}

export type StageLayer = { key: string; from: number; to?: number; node: (t: number) => ReactNode };

/** The base surface plus its layers. */
export function Staged({ t, layers, children }: { t: number; layers: StageLayer[]; children: ReactNode }) {
  return (
    <div className="relative h-full">
      {children}
      {layers.map((l) => <Layer key={l.key} t={t} from={l.from} to={l.to}>{l.node(t)}</Layer>)}
    </div>
  );
}

/* ---------- small pieces ---------- */

export function PrLink({ title, num, state, tone = "success" }: { title: string; num: number; state: string; tone?: "success" | "iris" | "warn" }) {
  return (
    <span className="mt-1.5 flex max-w-full items-center gap-2 rounded-[10px] border border-(--d-line) border-s-[3px] border-s-(--d-iris) bg-(--d-cloud) px-2.5 py-1.5">
      <Ico name="pr" size={14} className="shrink-0 text-(--d-iris-text)" />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12px] font-semibold">{title} <span className="font-normal text-(--d-muted)">#{num}</span></span>
      </span>
      <Chip tone={tone} className="shrink-0">{state}</Chip>
    </span>
  );
}

export function Attach({ name, meta }: { name: string; meta: string }) {
  return (
    <span className="mt-1.5 inline-flex max-w-full items-center gap-2 rounded-[10px] border border-(--d-line) bg-(--d-cloud) px-2 py-1 text-[11.5px]">
      <Ico name="file" size={13} className="shrink-0 text-(--d-muted)" /><span className="truncate font-medium">{name}</span><span className="shrink-0 text-(--d-muted)">{meta}</span>
    </span>
  );
}

/* ---------- Slack: the report coming in (code.a) ---------- */

/** #bugs with the latest bug report; Vixi reads it (highlight + a "seen" reaction). */
export function BugChannel({ t, readAt }: { t: number; readAt: number }) {
  const s = useT("demos.code.slack");
  return (
    <ChannelSurface t={t} title={s("channel")} sub={s("sub")}
      msgs={[
        { who: s("dana"), hue: HUES.peach, time: "9:12", text: s("m1"), dim: true },
        { who: s("sam"), hue: HUES.sky, time: "9:20", text: s("m2"), dim: true },
        { who: s("marcus"), hue: HUES.mint, time: "9:41", lit: [readAt, readAt + 3200], react: { at: readAt + 1700, text: s("seen") },
          text: <>{s("bug")}<br /><Attach name="login-bug.png" meta="214 KB" /></> },
      ]}
      composer={{ placeholder: s("placeholder") }} />
  );
}

/** A Slack thread: the parent message, then Vixi's reply landing as a real message (with a link card). */
export function ThreadSurface({ t, channel, parent, replyAt, reply, card, react }: {
  t: number; channel: string;
  parent: { who: string; hue: string; time: string; text: ReactNode; attach?: ReactNode };
  replyAt: number; reply: ReactNode; card?: ReactNode; react?: { at: number; text: string };
}) {
  const s = useT("demos.code.slack");
  const ch = useT("demos.surfaces.channel");
  const typing = t >= replyAt - 1100 && t < replyAt;
  const sent = t >= replyAt;
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)" data-thread={sent ? "replied" : "open"}>
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="slack" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold">{channel}<span className="font-normal text-(--d-muted)"> · {s("thread")}</span></p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden px-1 pb-2">
        <div className="flex gap-2.5 rounded-xl px-2.5 py-1.5">
          <Person name={parent.who} hue={parent.hue} size={30} />
          <div className="min-w-0 leading-tight">
            <p className="flex items-center gap-1.5 text-[12.5px]"><b>{parent.who}</b><span className="text-[10.5px] text-(--d-muted)">{parent.time}</span></p>
            <p className="mt-0.5 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{parent.text}</p>
            {parent.attach}
          </div>
        </div>
        <p className="flex items-center gap-2 px-2.5 text-[10.5px] font-medium text-(--d-muted)"><span className="h-px flex-1 bg-(--d-line)" />{sent ? s("oneReply") : s("replies")}<span className="h-px flex-1 bg-(--d-line)" /></p>
        {sent && (
          <div className="dm-rise flex gap-2.5 rounded-xl bg-(--d-iris-soft) px-2.5 py-1.5">
            <TutiFigure size={30} pose="code" className="shrink-0" />
            <div className="min-w-0 leading-tight">
              <p className="flex items-center gap-1.5 text-[12.5px]"><b>{s("you")}</b><span className="inline-flex items-center gap-1 rounded-full bg-(--d-paper) px-1.5 text-[10px] text-(--d-muted)">{ch("sentByTuti")}</span><span className="text-[10.5px] text-(--d-muted)">{s("now")}</span></p>
              <p className="mt-0.5 text-[12.5px] leading-[17px] @3xl:text-[13px] @3xl:leading-[18px]">{reply}</p>
              {card}
              {react && t >= react.at && <p className="dm-pop mt-1.5 inline-flex items-center gap-1 rounded-full border border-(--d-line) bg-(--d-paper) px-1.5 text-[11px]">{react.text}</p>}
            </div>
          </div>
        )}
        {typing && <p className="dm-fade flex items-center gap-1.5 px-3 text-[11.5px] text-(--d-muted)"><Spinner size={10} />{s("typing")}</p>}
      </div>
      <div className="px-3 pb-3">
        <div className="flex h-10 items-center gap-2 rounded-xl border border-(--d-line) px-3 text-[12.5px] text-(--d-muted)">{s("replyPlaceholder")}</div>
      </div>
    </div>
  );
}

/* ---------- GitHub: the ticket (code.b) ---------- */

export type TicketCopy = { repo: string; tab: string; title: string; num: number; labels: string[]; by: string; open: string; body: string[] };

export function TicketPanel({ t, at, copy }: { t: number; at: number; copy: TicketCopy }) {
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)">
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="github" size={22} />
        <p className="flex-1 truncate text-[13px] font-semibold"><span dir="ltr">{copy.repo}</span> <span className="font-normal text-(--d-muted)">· {copy.tab}</span></p>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden p-3.5 @3xl:p-4">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-(--d-success-soft) text-(--d-success-text)"><Ico name="issue" size={14} /></span>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold leading-[20px] @3xl:text-[16px]">{copy.title} <span className="font-normal text-(--d-muted)">#{copy.num}</span></p>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-(--d-muted)">
              <Chip tone="success">{copy.open}</Chip>{copy.labels.map((l) => <Chip key={l} tone="iris">{l}</Chip>)}<span>{copy.by}</span>
            </p>
          </div>
        </div>
        <ul className="mt-3.5 flex flex-col gap-1.5 rounded-[14px] border border-(--d-line) bg-(--d-cloud) p-3 text-[12.5px] leading-[18px] @3xl:text-[13px]">
          {copy.body.map((b, i) => (
            <li key={b} className={cx("flex gap-2 rounded-lg px-1.5 py-0.5 dm-t", t >= at + 300 + i * 650 && t < at + 1000 + i * 650 && "bg-(--d-iris-soft)")}>
              <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-(--d-muted)" aria-hidden />{b}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------- GitHub: the review on the PR (code.c, github.a) ---------- */

export type ReviewComment = { at: number; where: string; text: string; kind: "bug" | "nit"; label: string };

/** A pull request's conversation: the review Vixi posted as you, with its inline comments landing one by one. */
export function PrReviewPanel({ t, repo, title, num, status, by, comments, verdict, verdictAt }: {
  t: number; repo: string; title: string; num: number; status: string; by: string; comments: ReviewComment[]; verdict: string; verdictAt: number;
}) {
  const ch = useT("demos.code.stage");
  return (
    <div className="flex h-full flex-col overflow-hidden dm-surface bg-(--d-paper)" data-review={t >= verdictAt ? "posted" : "open"}>
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-3.5">
        <AppTile app="github" size={22} />
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold"><span dir="ltr">{repo}</span> <span className="font-normal text-(--d-muted)">· {ch("pr")}</span></p>
        <Chip tone="success"><Ico name="pr" size={11} />{status}</Chip>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden p-3.5 @3xl:p-4">
        <p className="text-[15px] font-semibold leading-[20px]">{title} <span className="font-normal text-(--d-muted)">#{num}</span></p>
        <p className="mt-0.5 text-[11.5px] text-(--d-muted)">{by}</p>
        <ul className="mt-3 flex flex-col gap-2">
          {comments.map((c) => t >= c.at && (
            <li key={c.where} className="dm-rise rounded-[12px] border border-(--d-line) bg-(--d-cloud) px-2.5 py-2 text-[12.5px] leading-[17px]">
              <p className="flex items-center gap-1.5 text-[11px] text-(--d-muted)"><TutiFigure size={20} pose="code" className="-my-1" /><span className="font-mono" dir="ltr">{c.where}</span><Chip tone={c.kind === "bug" ? "danger" : "plain"} className="ms-auto">{c.label}</Chip></p>
              <p className="mt-1">{c.text}</p>
            </li>
          ))}
        </ul>
        {t >= verdictAt && (
          <p className="dm-pop mt-3 flex items-center gap-2 rounded-[12px] border border-[color-mix(in_oklab,var(--d-warn)_40%,var(--d-line))] bg-(--d-cloud) px-2.5 py-2 text-[12.5px] font-medium text-(--d-warn-text)"><Ico name="pen" size={14} />{verdict}</p>
        )}
      </div>
    </div>
  );
}

/* ---------- a reminder (github.a) ---------- */

export function ReminderCard({ t, at, app = "calendar", time, text, sub }: { t: number; at: number; app?: AppKey; time: string; text: string; sub: string }) {
  return t >= at ? (
    <div className="dm-land absolute inset-x-3 bottom-3 flex items-center gap-3 rounded-[14px] border border-(--d-line) bg-(--d-paper) px-3 py-2.5 shadow-[var(--d-raise)]" data-reminder>
      <AppTile app={app} size={30} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-[13px] font-semibold">{text}</p>
        <p className="truncate text-[11.5px] text-(--d-muted)">{sub}</p>
      </div>
      <Chip tone="iris" className="shrink-0"><Ico name="bell" size={11} />{time}</Chip>
    </div>
  ) : null;
}

export { Mention };
