"use client";
/**
 * Flashcard review: five due cards from a lecture. Tap the card (or press Space) to flip it; then rate it Again, Hard,
 * Good or Easy (or press 1–4). Each button shows the gap it schedules, from the card's memory state (logic.ts), the way
 * the app's FSRS scheduler does. The back of each card shows the slide it came from.
 * Copy: demos.eduPlay.cards.
 */
import { useState, type KeyboardEvent } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { Ico } from "../icons";
import { cx } from "../kit";
import { RATINGS, nextIntervals, splitInterval, type Rating } from "./logic";
import { PlayWindow, TryHint, usePlayIntro } from "./play-kit";

const STABILITY = [0, 3, 0, 1, 8];
const N = STABILITY.length;
const TONE: Record<Rating, string> = {
  again: "hover:bg-(--d-danger-soft) active:bg-(--d-danger-soft)",
  hard: "hover:bg-[color-mix(in_oklab,var(--d-warn)_16%,transparent)]",
  good: "hover:bg-(--d-success-soft)",
  easy: "hover:bg-(--d-success-soft)",
};

export function FlashcardsDemo({ className }: { className?: string }) {
  const s = useT("demos.eduPlay.cards");
  const { ref } = usePlayIntro(600);
  const [i, setI] = useState(0);
  const [back, setBack] = useState(false);
  const [log, setLog] = useState<Array<{ r: Rating; mins: number }>>([]);
  const done = i >= N;
  const iv = done ? null : nextIntervals({ stability: STABILITY[i] });
  const label = (mins: number) => { const [n, u] = splitInterval(mins); return s(`units.${u}`, { n }); };
  const rateCard = (r: Rating) => {
    if (!back || !iv) return;
    setLog((l) => [...l, { r, mins: iv[r] }]);
    setBack(false);
    setI((x) => x + 1);
  };
  const onKey = (e: KeyboardEvent) => {
    if (done) return;
    if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); setBack((b) => !b); }
    const k = Number(e.key);
    if (k >= 1 && k <= 4) rateCard(RATINGS[k - 1]);
  };
  const soonest = log.length ? Math.min(...log.map((l) => l.mins)) : 0;
  const isNew = !done && STABILITY[i] === 0;

  return (
    <PlayWindow id="edu.cards" innerRef={ref} label={s("label")} title={s("title")} pose="read" className={cx("h-[560px]", className)}>
      <div className="flex h-full flex-col px-4 pb-4 pt-4 @md:px-6" onKeyDown={onKey}>
        <div className="flex items-center justify-between gap-2 text-[12px] text-(--d-muted)">
          <span className="truncate">{s("deck")}</span>
          <span className="shrink-0 tabular-nums" data-testid="cards-progress">{s("progress", { n: Math.min(i + 1, N), total: N })}</span>
        </div>
        <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-(--d-mist)">
          <div className="h-full rounded-full dm-t" style={{ width: `${(i / N) * 100}%`, background: "var(--d-prism)" }} />
        </div>

        {!done ? (
          <>
            <button
              key={i} type="button" onClick={() => setBack((b) => !b)} data-testid="card-flip" data-back={back}
              aria-label={back ? s("showFront") : s("showBack")}
              className="ep-flip ep-deal mt-4 min-h-0 w-full flex-1 text-start focus-visible:outline-2 focus-visible:outline-(--d-iris) rounded-[22px]"
            >
              <span className="ep-flip-inner block h-full">
                <span className="ep-face flex flex-col items-center justify-center rounded-[22px] border border-(--d-line) bg-(--d-paper) p-5 text-center shadow-[var(--d-raise)]">
                  <span className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-(--d-muted)">{isNew ? s("new") : s("term")}</span>
                  <span className="mt-3 text-[19px] font-semibold leading-snug tracking-[-0.01em] @md:text-[22px]">{s(`items.${i}.front`)}</span>
                  <span className="mt-5 inline-flex items-center gap-1.5 text-[11.5px] text-(--d-muted)"><Ico name="arrow" size={11} className="rotate-90" />{s("tapToFlip")}</span>
                </span>
                <span className="ep-face ep-face-back flex flex-col items-center justify-center rounded-[22px] border border-(--d-line) bg-(--d-cloud) p-5 text-center">
                  <span className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-(--d-muted)">{s("answer")}</span>
                  <span className="mt-3 text-[15px] leading-[22px] @md:text-[16.5px]">{s(`items.${i}.back`)}</span>
                  <span className="mt-4 inline-flex items-center gap-1 text-[11.5px] text-(--d-muted)"><Ico name="file" size={11} />{s(`items.${i}.source`)}</span>
                </span>
              </span>
            </button>
            <div className="mt-4 grid grid-cols-4 gap-1.5" role="group" aria-label={s("rateLabel")}>
              {RATINGS.map((r, k) => (
                <button
                  key={r} type="button" disabled={!back} onClick={() => rateCard(r)} data-testid={`rate-${r}`}
                  className={cx("flex flex-col items-center justify-center rounded-[14px] bg-(--d-mist) px-1 py-2 leading-tight dm-t disabled:cursor-default disabled:opacity-60", back && TONE[r])}
                  aria-keyshortcuts={String(k + 1)}
                >
                  <span className="text-[13px] font-semibold">{s(`rate.${r}`)}</span>
                  <span className="mt-0.5 text-[11.5px] tabular-nums text-(--d-muted)" data-testid={`interval-${r}`}>{iv ? label(iv[r]) : ""}</span>
                </button>
              ))}
            </div>
            <div className="mt-2.5 flex justify-center"><TryHint hidden={log.length > 0}>{back ? s("tryRate") : s("try")}</TryHint></div>
          </>
        ) : (
          <div className="ep-deal mt-4 flex flex-1 flex-col items-center justify-center rounded-[22px] border border-(--d-line) bg-(--d-cloud) p-6 text-center" data-testid="cards-done">
            <span className="inline-flex size-10 items-center justify-center rounded-full bg-(--d-success-soft) text-(--d-success-text)"><Ico name="check" size={18} stroke={2.4} /></span>
            <p className="mt-3 text-[17px] font-semibold">{s("doneTitle", { total: N })}</p>
            <p className="mt-1.5 max-w-[300px] text-[13px] leading-[19px] text-(--d-muted)">{s("doneBody", { next: label(soonest), again: log.filter((l) => l.r === "again").length })}</p>
            <button type="button" onClick={() => { setI(0); setLog([]); setBack(false); }} className="mt-4 inline-flex h-8 items-center rounded-full bg-(--d-mist) px-3.5 text-[12.5px] font-medium">{s("restart")}</button>
          </div>
        )}
      </div>
    </PlayWindow>
  );
}
