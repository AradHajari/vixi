"use client";
// Memory review (F3): about every 3 months the memory page offers a review. Vixi proposes merges, fixes and removals
// (sidecar vixi-memory/sweep.py); the user sees each one and applies only what they keep ticked. Nothing changes
// before Apply; whatever leaves the live memory goes to the Archive (restorable). Mobile twin: apps/mobile
// src/components/MemoryReview.tsx. Strings: app.knows.sweep.
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryReviewStatus, ReviewProposal } from "@hermes/client";
import { factForYou } from "@hermes/protocol";
import { errorMessage } from "../../lib/hermes";
import { useLocale, useT } from "../i18n/provider";
import { Empty, ErrorBox, Modal, Spinner, cx } from "../ui";
import { useApp } from "./app-root";
import { formatDay } from "./billing-banner";
import { Icon } from "./icons";
import "./memory-review.css";

const POLL_MS = 1500;

/** The review's status, polled while one is being prepared. `start` / `apply` / `snooze` / `swap` update it. */
export function useMemoryReview() {
  const { client } = useApp();
  const [status, setStatus] = useState<MemoryReviewStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const s = await client.memoryReview();
      if (!alive.current) return;
      setStatus(s); setError(null);
      if (timer.current) clearTimeout(timer.current);
      if (s.running) timer.current = setTimeout(() => void load(), POLL_MS);
    } catch (e) {
      // An older instance has no review route: the feature just stays hidden.
      if (alive.current) setStatus(null);
      if (alive.current && (e as { status?: number })?.status !== 404) setError(errorMessage(e));
    }
  }, [client]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); };
  }, [load]);
  const act = useCallback(async (fn: () => Promise<MemoryReviewStatus>) => {
    const s = await fn();
    if (!alive.current) return s;
    setStatus(s); setError(null);
    if (s.running) { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void load(), POLL_MS); }
    return s;
  }, [load]);
  return {
    status, error, reload: load,
    start: () => act(() => client.startMemoryReview()),
    apply: (approve: string[], dismiss: string[]) => act(() => client.applyMemoryReview(approve, dismiss)),
    snooze: (days = 30) => act(() => client.snoozeMemoryReview(days)),
    swap: (id: string) => act(() => client.swapMemoryReview(id)),
  };
}
export type MemoryReviewCtl = ReturnType<typeof useMemoryReview>;

/** The offer on the memory page: when a review is due, or one is waiting with suggestions. */
export function ReviewOffer({ review, onOpen }: { review: MemoryReviewCtl; onOpen: () => void }) {
  const t = useT("app.knows.sweep");
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const s = review.status;
  if (!s || (!s.due && !s.pending && !s.running)) return null;
  const waiting = s.pending > 0;
  const start = async () => {
    setBusy(true);
    try { await review.start(); onOpen(); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  };
  const later = async () => {
    setBusy(true);
    try { await review.snooze(30); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  };
  return (
    <div role="status" className="card mr-offer vx-rise" data-testid="review-offer">
      <span aria-hidden className="mr-offer-icon"><Icon name="sparkle" /></span>
      <div className="mr-offer-text">
        <p className="mr-offer-title">{waiting ? t("pendingTitle") : s.running ? t("runningTitle") : t("offerTitle")}</p>
        <p className="mr-offer-body">{waiting ? t("pendingBody", { count: s.pending }) : s.running ? t("runningHint") : t("offerBody")}</p>
      </div>
      <div className="mr-offer-actions">
        {!waiting && !s.running && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void later()} data-testid="review-later">{t("later")}</button>
        )}
        <button
          type="button" className="btn btn-primary btn-sm" disabled={busy}
          onClick={() => (waiting || s.running ? onOpen() : void start())} data-testid="review-start"
        >
          {busy && <Spinner />}{waiting || s.running ? t("open") : t("start")}
        </button>
      </div>
    </div>
  );
}

/** The review itself: preparing, nothing to change, or the list of suggestions to tick and apply. */
export function ReviewModal({ open, onClose, review, onApplied }: {
  open: boolean; onClose: () => void; review: MemoryReviewCtl; onApplied: () => void;
}) {
  const t = useT("app.knows.sweep");
  const common = useT("app.common");
  const locale = useLocale();
  const { toast } = useApp();
  const s = review.status;
  const pending = (s?.review?.proposals ?? []).filter((p) => p.status === "pending");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [startError, setStartError] = useState(false);
  const seen = useRef<string>("");
  // Every suggestion starts ticked; the user unticks what they do not want (and sees each one before Apply).
  const reviewId = s?.review?.id ?? "";
  useEffect(() => {
    if (!open || !reviewId || seen.current === reviewId) return;
    seen.current = reviewId;
    // Only exact duplicates found by the rules start ticked (nothing is lost). A removal, a correction, "keep the
    // newer one" and any suggestion from the model wait for the user's own tick: one tap on Apply never archives
    // something they did not choose.
    setPicked(new Set(pending.filter((p) => p.kind === "merge" && p.source === "rules").map((p) => p.id)));
  }, [open, reviewId, pending]);
  // Opening with nothing prepared yet (from the menu): start one.
  useEffect(() => {
    if (!open || !s || s.running || pending.length || busy) return;
    if (s.review && s.last_run) return;            // a finished review with nothing left: show "tidy"
    setStartError(false);
    review.start().catch(() => setStartError(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const approve = pending.filter((p) => picked.has(p.id)).map((p) => p.id);
  const apply = async () => {
    setBusy("apply");
    try {
      const r = await review.apply(approve, pending.filter((p) => !picked.has(p.id)).map((p) => p.id));
      const failed = (r.review?.proposals ?? []).filter((p) => approve.includes(p.id) && p.status === "failed").length;
      toast(failed ? t("appliedSome", { count: approve.length - failed, failed }) : t("applied", { count: approve.length }), failed ? "error" : "success");
      onApplied();
      onClose();
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  const notNow = async () => {
    if (!pending.length) { onClose(); return; }
    setBusy("later");
    try { await review.snooze(30); onClose(); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  };
  const swap = async (id: string) => {
    setBusy(id);
    try { await review.swap(id); } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  };

  const running = !!s?.running || (!s?.review && !startError && !review.error);
  const body = startError || (review.error && !s) ? (
    <ErrorBox onRetry={() => { setStartError(false); review.start().catch(() => setStartError(true)); }}>{t("startFailed")}</ErrorBox>
  ) : running ? (
    <div className="mr-running vx-fade" data-testid="review-running">
      <Spinner label={t("runningTitle")} />
      <p className="mr-running-title">{t("running", { count: s?.facts ?? 0 })}</p>
      <p className="mr-running-hint">{t("runningHint")}</p>
    </div>
  ) : pending.length === 0 ? (
    <div data-testid="review-tidy">
      <Empty icon={<Icon name="check-circle" />} title={t("tidyTitle")}>
        {s?.next_due ? t("tidyNext", { date: formatDay(s.next_due, locale) }) : t("tidyBody")}
      </Empty>
    </div>
  ) : (
    <ul className="group mr-list vx-stagger" data-testid="review-list">
      {pending.map((p) => (
        <ProposalRow key={p.id} p={p} checked={picked.has(p.id)} onToggle={() => toggle(p.id)} onSwap={() => void swap(p.id)} busy={busy === p.id} />
      ))}
    </ul>
  );

  return (
    <Modal
      open={open} size="lg" onClose={() => !busy && onClose()} title={t("title")} description={t("description")}
      footer={pending.length > 0 && !running ? (
        <div className="mr-foot">
          <p className="mr-foot-note"><Icon name="archive" />{t("archiveNote")}</p>
          <div className="mr-foot-actions">
            <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => void notNow()} data-testid="review-not-now">{t("notNow")}</button>
            <button type="button" className="btn btn-primary" disabled={!!busy || approve.length === 0} onClick={() => void apply()} data-testid="review-apply">
              {busy === "apply" && <Spinner />}{t("apply", { count: approve.length })}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-secondary" onClick={onClose} data-testid="review-close">{common("close")}</button>
      )}
    >
      <div key={running ? "run" : pending.length ? "list" : "tidy"} className="vx-fade">{body}</div>
    </Modal>
  );
}

function ProposalRow({ p, checked, onToggle, onSwap, busy }: { p: ReviewProposal; checked: boolean; onToggle: () => void; onSwap: () => void; busy: boolean }) {
  const t = useT("app.knows.sweep");
  const locale = useLocale();
  const reason = p.reason === "duplicate" ? t("reasonDuplicate") : p.reason === "conflict" ? t("reasonConflict") : p.reason;
  const kept = p.kind === "resolve" ? p.facts[0] : null;
  const gone = p.kind === "resolve" ? p.facts.slice(1) : p.facts;
  const id = `mr-${p.id}`;
  return (
    <li className={cx("group-row mr-row", !checked && "mr-off")} data-testid="review-item" data-kind={p.kind}>
      <input id={id} type="checkbox" className="mr-check" checked={checked} onChange={onToggle} aria-describedby={`${id}-why`} data-testid="review-check" />
      <div className="mr-main">
        <label htmlFor={id} className="mr-kind"><span className={cx("badge", p.kind === "remove" ? "badge-warn" : "badge-accent")}>{t(`kind.${p.kind}`)}</span></label>
        {kept && (
          <p dir="auto" className="mr-fact mr-keep"><Icon name="check" className="mr-mark" />{factForYou(kept.text)}<span className="mr-date">{dayOf(kept.date, locale)}</span></p>
        )}
        {gone.map((f, i) => (
          <p key={`${f.path}-${i}`} dir="auto" className={cx("mr-fact", p.kind !== "update" && "mr-gone")}>
            {p.kind !== "update" && <Icon name="x" className="mr-mark" />}{factForYou(f.text)}<span className="mr-date">{dayOf(f.date, locale)}</span>
          </p>
        ))}
        {(p.kind === "merge" || p.kind === "update") && p.text && (
          <p dir="auto" className="mr-fact mr-new"><span className="mr-arrow" aria-hidden>→</span><span className="sr-only">{t("becomes")} </span>{factForYou(p.text)}</p>
        )}
        <p id={`${id}-why`} dir="auto" className="mr-why">{reason}</p>
        {p.kind === "resolve" && (
          <button type="button" className="btn btn-ghost btn-sm mr-swap" disabled={busy} onClick={onSwap} data-testid="review-swap">
            {busy && <Spinner />}{t("keepOther")}
          </button>
        )}
      </div>
    </li>
  );
}

function dayOf(iso: string, locale: string): string {
  if (!iso) return "";
  try { return formatDay(iso, locale); } catch { return iso; }
}
