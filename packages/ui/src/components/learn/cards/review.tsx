"use client";
// Review session (study overlay: ?study=review, deck:<id>, set:<id>:review): the due queue across decks, one big
// card, flip on click / Space, Again · Hard · Good · Easy in one row with the next interval on each, keys 1–4.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Rating, ReviewDue } from "@hermes/protocol";
import { ErrorBox, Skeleton, cx } from "../../ui";
import { Vixi } from "../../brand/vixi";
import { useT } from "../../i18n/provider";
import { useApp } from "../../app/app-root";
import { errorMessage } from "../../../lib/hermes";
import { RATINGS, ratingIntervals, requeue } from "../lib";
import { ChatLink as Link } from "../overlay/link";
import { useStudyClose, useStudyTitle } from "../overlay/context";
import { studyHref } from "../overlay/target";
import { Kbd, LearnPage, ProgressBar, pill, useEdu, useLoad } from "../ui";
import { FlipCard } from "./flip-card";

type Item = ReviewDue["cards"][number];

const RATING_NAME: Record<Rating, string> = { 1: "again", 2: "hard", 3: "good", 4: "easy" };
/** `deckId`: one deck; `setId`: the decks of a study set; neither: everything due. */
export function ReviewSession({ deckId = null, setId = null }: { deckId?: string | null; setId?: string | null }) {
  const t = useT("app.learn.cards.review");
  const edu = useEdu();
  const { toast } = useApp();
  const close = useStudyClose();
  // `more`: where the session links to besides closing (the deck's cards, the set).
  const src = useLoad<{ title: string; more: { href: string; label: string } | null; cards: Item[] }>(`review:${deckId}:${setId}`, async () => {
    if (deckId) {
      const [due, deck] = await Promise.all([edu.reviewDue({ deckId, limit: 200 }), edu.deck(deckId)]);
      return { title: deck.title, more: { href: studyHref(`deck:${deckId}:cards`), label: t("allCards") }, cards: due.cards };
    }
    if (setId) {
      const [due, set] = await Promise.all([edu.reviewDue({ limit: 500 }), edu.set(setId)]);
      const ids = new Set(set.decks.map((d) => d.id));
      return { title: set.title, more: { href: studyHref(`set:${setId}:cards`), label: set.title }, cards: due.cards.filter((c) => ids.has(c.deckId)) };
    }
    const due = await edu.reviewDue({ limit: 200 });
    return { title: t("dueToday"), more: null, cards: due.cards };
  });

  const inSheet = useStudyTitle(src.data?.title);
  const [queue, setQueue] = useState<Item[] | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  const shownAt = useRef(Date.now());
  useEffect(() => { if (src.data && queue === null) setQueue(src.data.cards); }, [src.data, queue]);
  const current = queue?.[0] ?? null;
  useEffect(() => { shownAt.current = Date.now(); setFlipped(false); }, [current?.card.id]);
  const intervals = useMemo(() => (current ? ratingIntervals(current.state, current.card.id) : null), [current]);

  const rate = useCallback(async (rating: Rating) => {
    if (!current || busy || !flipped) return;
    setBusy(true);
    try {
      const r = await edu.review({ cardId: current.card.id, rating, durationMs: Date.now() - shownAt.current });
      setDone((n) => n + 1);
      if (rating === 1) setAgain((n) => n + 1);
      setQueue((q) => requeue(q ?? [], { ...current, state: r.state }, r.state.due));
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }, [current, busy, flipped, edu, toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select")) return;
      if (e.key === " " || e.key === "Enter") {
        // A focused button / link handles Space and Enter itself (the card button flips natively).
        if (t?.closest("button, a")) return;
        e.preventDefault(); setFlipped((f) => !f); return;
      }
      const r = RATINGS.find((x) => x.key === e.key);
      if (r) { e.preventDefault(); void rate(r.rating); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [rate]);

  // Touch: swipe the card to flip it; once the answer shows, swipe right = Good, left = Again.
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => { const p = e.touches[0]; touch.current = p ? { x: p.clientX, y: p.clientY } : null; };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current, p = e.changedTouches[0];
    touch.current = null;
    if (!s || !p) return;
    const dx = p.clientX - s.x, dy = p.clientY - s.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (!flipped) setFlipped(true);
    else void rate((document.documentElement.dir === "rtl" ? dx < 0 : dx > 0) ? 3 : 1);
  };

  if (src.error) return <LearnPage><ErrorBox onRetry={src.reload}>{src.error}</ErrorBox></LearnPage>;
  if (!src.data || !queue) return <LearnPage><Skeleton className="h-4 w-40" /><Skeleton className="mt-8 h-[min(48vh,400px)] rounded-[var(--r-xl)]" /></LearnPage>;
  const total = done + queue.length;

  return (
    <div className="lr-session" data-testid="review">
      <div className="lr-session-top">
        {/* In the overlay the sheet header carries the title; the hidden copy keeps it readable for tests and standalone use. */}
        <p className={inSheet ? "sr-only" : "truncate pb-2 text-fs-15 font-semibold tracking-tight"} data-testid="review-title">{src.data.title}</p>
        <div className="flex min-h-7 items-center gap-3">
          <ProgressBar value={total ? done / total : 1} label={t("sessionProgress")} />
          <span className="shrink-0 text-xs tabular-nums text-muted" data-testid="review-count">{t("progress", { current: Math.min(done + 1, total), total })}</span>
          {src.data.more && <Link href={src.data.more.href} className="btn btn-ghost btn-sm -me-2.5 shrink-0" data-testid="review-more">{src.data.more.label}</Link>}
        </div>
      </div>

      {current ? (
        <>
          <div className="lr-session-main" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            <div className="justify-center">
              <div key={current.card.id} className={done ? "lr-card-in" : "vx-fade"}>
                <FlipCard card={current.card} flipped={flipped} onFlip={() => setFlipped((f) => !f)} footer={t("flipHint")} />
              </div>
              <p className={cx("mt-3 min-h-4 text-center text-xs text-muted transition-opacity duration-[var(--t-2)]", current.card.source?.quote && flipped ? "opacity-100" : "opacity-0")}>
                {current.card.source?.quote ? t("fromYourNotes", { quote: current.card.source.quote }) : null}
              </p>
            </div>
          </div>
          <div className="lr-session-bar">
            {/* Both states sit in one grid cell, so the bar never changes height when the card flips. */}
            <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
              <div className={cx("lr-rate transition-opacity duration-[var(--t-2)]", !flipped && "pointer-events-none opacity-0")} role="group" aria-label={t("howWell")} data-testid={flipped ? "ratings" : undefined} aria-hidden={!flipped}>
                {RATINGS.map((r) => (
                  <button key={r.rating} type="button" disabled={busy || !flipped} tabIndex={flipped ? 0 : -1} onClick={() => void rate(r.rating)} data-rating={r.rating}>
                    <span>{t(`ratings.${RATING_NAME[r.rating]}`)}</span>
                    <span data-testid={`interval-${r.rating}`}>{intervals?.[r.rating]}</span>
                  </button>
                ))}
              </div>
              {!flipped && <button type="button" className={cx(pill("primary", "lg"), "vx-fade h-[52px] w-full")} onClick={() => setFlipped(true)} data-testid="show-answer">{t("showAnswer")}</button>}
            </div>
            <p className="mt-3 hidden items-center justify-center gap-1.5 text-xs text-faint-text md:flex">
              {t.rich("keysHint", { space: <Kbd>Space</Kbd>, rate: <><Kbd>1</Kbd><Kbd>2</Kbd><Kbd>3</Kbd><Kbd>4</Kbd></> })}
            </p>
          </div>
        </>
      ) : (
        <div className="lr-session-main">
          <div className="justify-center">
            <div className="lr-result" data-testid="review-done">
              {/* MASCOT HOOK: the Shell lane's <Vixi state="done" /> (components/brand/vixi.tsx): one happy hop, then idle. */}
              <Vixi state={done ? "done" : "idle"} size={96} />
              <h1 className="lr-result-title">{done ? t("sessionDone") : t("nothingDue")}</h1>
              <p className="lr-result-text">
                {done ? (again ? t("reviewedAgain", { count: done, again }) : t("reviewed", { count: done })) : t("caughtUp")}
              </p>
              <div className="lr-result-actions">
                {src.data.more && <Link href={src.data.more.href} className={pill("secondary", "lg")}>{src.data.more.label}</Link>}
                {close ? <button type="button" className={pill("primary", "lg")} onClick={close} data-testid="review-back-to-chat">{t("backToChat")}</button>
                  : <Link href="/app" className={pill("primary", "lg")}>{t("backToChat")}</Link>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
