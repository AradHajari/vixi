"use client";
import { useState } from "react";
import { Icon, type IconName } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";
import type { ChatScript, DemoUi } from "./types";
import type { Timeline } from "./timeline";

/** The tool a step belongs to, read from its words. */
export function stepIcon(label: string): IconName {
  const l = label.toLowerCase();
  const rules: Array<[RegExp, IconName]> = [
    [/remember|memory|preference|usual/, "brain"],
    [/calendar|invite|meeting|free time|schedule/, "calendar"],
    [/flight|trip|seat|hotel|itinerary/, "plane"],
    [/slack|#\w|channel|thread|post/, "hash"],
    [/mail|inbox|draft|repl/, "mail"],
    [/pay|bill|\$|card|limit|price|store|watch/, "card"],
    [/pull request|\bpr\b|review|diff|issue|label/, "branch"],
    [/test|claude|codex|prompt|bug|terminal|build/, "terminal"],
    [/file|doc|drive|notes|pdf|save/, "file"],
    [/phone|laptop|mac|device/, "laptop"],
  ];
  for (const [re, ic] of rules) if (re.test(l)) return ic;
  return "search";
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("dm-spin size-3 shrink-0", className)} aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".22" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Check({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("size-3.5 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

function Glyph({ name }: { name: IconName }) {
  return (
    <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-[6px]" style={{ background: "color-mix(in oklab, currentColor 7%, transparent)", boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 14%, transparent)" }}>
      <Icon name={name} className="size-3" />
    </span>
  );
}

function StepsStrip({ steps, label }: { steps: string[]; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="dm-fade">
      <button type="button" tabIndex={-1} aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="-ms-1 flex h-[26px] items-center gap-1.5 rounded-lg px-1 text-[12.5px] font-medium text-(--d-success-text) hover:opacity-75">
        <svg viewBox="0 0 16 16" className={cx("size-3 transition-transform", open && "rotate-90")} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="m6 3 5 5-5 5" /></svg>
        <span className="flex -space-x-1">{steps.map((s) => <span key={s} className="rounded-[6px] bg-(--d-paper) ring-2 ring-(--d-paper)"><Glyph name={stepIcon(s)} /></span>)}</span>
        {label}
      </button>
      {open && (
        <ul className="dm-fade mt-1 grid gap-0.5">
          {steps.map((s) => <li key={s} className="flex items-center gap-2.5 py-[3px] text-[13px] font-medium text-(--d-success-text)"><Glyph name={stepIcon(s)} /><span className="flex-1 truncate">{s}</span><Check /></li>)}
        </ul>
      )}
    </div>
  );
}

/** The chat column: your request, Vixi's steps, the approval card, the answer and the composer. */
export function ChatColumn({ chat, tl, t, ui, className }: { chat: ChatScript; tl: Timeline; t: number; ui: DemoUi; className?: string }) {
  const working = t >= tl.bubble + 300 && t < tl.end;
  const done = t >= tl.end;
  const folded = t >= tl.card;
  const approved = t >= tl.approve;
  return (
    <div className={cx("flex min-h-0 flex-col bg-(--d-paper)", className)}>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-hidden px-4 pt-6 @3xl:justify-start [&>*]:shrink-0">
        {t < tl.bubble ? null : (
          <p className="dm-rise ms-auto w-fit max-w-[88%] rounded-[18px] rounded-ee-[6px] bg-ink px-3.5 py-2 text-[14.5px] leading-[20px] text-paper">{chat.prompt}</p>
        )}
        {(working || done) && (
          <p className={cx("dm-fade flex items-center gap-1.5 text-[12.5px] font-medium", done ? "text-(--d-success-text)" : "text-(--d-muted)")}>
            {done ? <Check className="size-3" /> : <Spinner />}
            {done ? chat.doneLabel : ui.working}
          </p>
        )}
        {t >= tl.stepAt(0) && !folded && (
          <ul className="grid gap-0.5">
            {chat.steps.map((s, i) => t >= tl.stepAt(i) && (
              <li key={s} className={cx("dm-rise flex items-center gap-2.5 py-[3px] text-[13px] font-medium dm-t", t >= tl.stepDone(i) ? "text-(--d-success-text)" : "text-(--d-ink)")}>
                <Glyph name={stepIcon(s)} />
                <span className="min-w-0 flex-1 truncate">{s}</span>
                {t >= tl.stepDone(i) ? <Check /> : <Spinner className="text-(--d-muted)" />}
              </li>
            ))}
          </ul>
        )}
        {folded && <StepsStrip steps={chat.steps} label={ui.steps.replace("{n}", String(chat.steps.length))} />}
        {folded && chat.chips && (
          <p className="dm-fade flex flex-wrap gap-1.5">
            {chat.chips.map((c) => <span key={c} className="rounded-full bg-(--d-iris-soft) px-2.5 py-1 text-[12px] font-medium text-(--d-iris-text)">✦ {c}</span>)}
          </p>
        )}
        {folded && chat.options && (
          <div className="dm-rise">
            <p className="text-[14px] text-ink">{chat.options.label}</p>
            <p className="mt-2 flex flex-wrap gap-2">
              {chat.options.items.map((o, i) => (
                <span key={o} className={cx("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13.5px] dm-t", i === chat.options!.picked ? "bg-ink text-paper" : "text-ink ring-1 ring-(--d-line)")}>
                  {i === chat.options!.picked && <Check className="size-3" />}{o}
                </span>
              ))}
            </p>
          </div>
        )}
        {folded && chat.card && (
          <div className="dm-rise rounded-[16px] border border-(--d-line) bg-(--d-cloud) p-3">
            <p className="truncate px-0.5 text-[12.5px] text-(--d-muted)"><span className="font-semibold text-ink">{chat.card.kind}</span> · {chat.card.question}</p>
            {chat.card.quotes && (
              <div className="mt-2.5 grid gap-1.5">
                {chat.card.quotes.map(([who, text]) => (
                  <p key={who} className="truncate rounded-[10px] bg-(--d-mist) px-3 py-2 text-[13px] text-ink"><span className="font-semibold">{who}</span> · {text}</p>
                ))}
              </div>
            )}
            {chat.card.rows && (
              <dl className="mt-1.5">
                {chat.card.rows.map(([k, v], i) => (
                  <div key={k} className={cx("flex items-center justify-between gap-3 px-0.5 py-2 text-[13px]", i > 0 && "border-t border-(--d-line)")}>
                    <dt className="text-(--d-muted)">{k}</dt><dd className="truncate text-ink">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            <div className="mt-2 grid h-8 [&>*]:[grid-area:1/1]">
              <p className={cx("flex items-center gap-1.5 px-0.5 text-[13px] font-medium text-(--d-success-text) dm-t", !approved && "opacity-0")}><Check />{chat.card.done}</p>
              {!approved && (
                <p className="flex justify-end gap-2">
                  <span className="inline-flex h-8 items-center rounded-full bg-(--d-mist) px-3.5 text-[13px] font-medium text-ink">{ui.deny}</span>
                  <span className={cx("inline-flex h-8 items-center gap-1 rounded-full bg-(--d-go) px-3.5 text-[13px] font-medium text-white dm-t", t >= tl.approve - 350 && "scale-95")}>{ui.approve}</span>
                </p>
              )}
            </div>
          </div>
        )}
        {t >= tl.answer && <p className="dm-rise text-[14.5px] leading-[21px] text-ink">{chat.answer}</p>}
      </div>
      <div className="m-4 mt-2 flex h-11 shrink-0 items-center gap-2 rounded-full bg-(--d-mist) ps-4 pe-1.5 text-[14.5px] text-(--d-muted) ring-1 ring-(--d-line)">
        <span className="flex-1 truncate">{t < tl.bubble ? <>{chat.prompt.slice(0, Math.max(0, Math.round((t / tl.bubble) * chat.prompt.length)))}<span className="dm-caret" /></> : ui.composer}</span>
        <Icon name="mic" className="size-4" />
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-(--d-paper) text-(--d-muted)">
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M8 13V3M4 7l4-4 4 4" /></svg>
        </span>
      </div>
    </div>
  );
}
