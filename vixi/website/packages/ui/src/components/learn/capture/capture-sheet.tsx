"use client";
// Phone-as-camera QR sheet (docs/education/CONTRACT.md §2.3, §3.4). Opens a single-use capture session for `target`,
// shows its QR code and short link, streams thumbnails in live (`capture` events, with a poll as backup), and hands
// the photos to `onDone`. Used by the chat composer, study-set sources and components/learn/teach/* (submissions, bulk).
import { useCallback, useEffect, useRef, useState } from "react";
import type { CaptureEvent, CaptureItem, CaptureTarget } from "@hermes/protocol";
import { qrMatrix } from "@hermes/client/qr";
import { eduApi } from "@hermes/client/edu";
import { useApp } from "../../app/app-root";
import { ErrorBox, Modal, Skeleton, Spinner, copyText, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { errorMessage } from "../../../lib/hermes";
import { LearnGlyph } from "../ui/glyphs";
import { applyCaptureEvent, formatRemaining, mergeItems, shortLink, type SheetState } from "./logic";

export interface CaptureSheetProps {
  open: boolean;
  onClose: () => void;
  /** What the photos are for; sent as `POST /v1/capture {target}`. */
  target: CaptureTarget;
  /** Sheet title (default "Use your phone camera"). */
  title?: string;
  /** One line under the title, e.g. "Photos go into this chat as attachments." */
  description?: string;
  /** Each photo as it arrives (live, via `capture` events). */
  onItem?: (item: CaptureItem, sessionId: string) => void;
  /**
   * The user pressed the primary button (or the phone pressed Send): the photos in order. The sheet shows a spinner
   * while this runs and closes when it resolves (the session is then closed server-side).
   */
  onDone?: (items: CaptureItem[], sessionId: string) => void | Promise<void>;
  /** Primary button label; gets the count appended ("Add 2 photos"). Default "Add". */
  doneLabel?: string;
  /** Finish by itself shortly after the phone presses Send (default true). */
  autoFinish?: boolean;
}

interface Session { id: string; url: string; expiresAt: number }
const POLL_MS = 4000;
const AUTO_FINISH_MS = 1200;

export function CaptureSheet({ open, onClose, target, title, description, onItem, onDone, doneLabel, autoFinish = true }: CaptureSheetProps) {
  const t = useT("app.learn.capture.sheet");
  const cm = useT("app.common");
  const { client, onEvent, toast } = useApp();
  const edu = useRef(eduApi(client)).current;
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<SheetState>({ items: [], status: "open", phoneDone: false });
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const targetKey = JSON.stringify(target);
  const live = useRef({ session, state, finishing, onItem, onDone });
  live.current = { session, state, finishing, onItem, onDone };

  const start = useCallback(async () => {
    setError(null);
    setSession(null);
    try {
      const c = await edu.createCapture(JSON.parse(targetKey) as CaptureTarget);
      setSession({ id: c.id, url: c.url, expiresAt: Date.parse(c.expiresAt) });
      setState((s) => ({ ...s, status: "open", phoneDone: false }));
    } catch (e) { setError(errorMessage(e)); }
  }, [edu, targetKey]);

  // Open → new session; close → end it (unless it was finished).
  useEffect(() => {
    if (!open) return;
    setState({ items: [], status: "open", phoneDone: false });
    setFinishing(false);
    void start();
    return () => {
      const s = live.current.session;
      if (s) void edu.closeCapture(s.id).catch(() => undefined);
    };
  }, [open, start, edu]);

  // Live items over the events socket.
  useEffect(() => {
    if (!open || !session) return;
    return onEvent("capture", (body) => {
      const e = body as CaptureEvent;
      if (e?.sessionId !== session.id) return;
      if (e.type === "item" && e.item) live.current.onItem?.(e.item, session.id);
      setState((s) => applyCaptureEvent(s, session.id, e));
    });
  }, [open, session, onEvent]);

  // Backup poll (missed socket frames, server-extended expiry) + the countdown tick.
  useEffect(() => {
    if (!open || !session) return;
    let stopped = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const schedule = () => { if (!stopped) pollTimer = setTimeout(runPoll, POLL_MS); };
    const runPoll = async () => {
      try {
        const s = await edu.capture(session.id);
        if (stopped) return;
        setSession((cur) => (cur && cur.id === s.id ? { ...cur, expiresAt: Date.parse(s.expiresAt) } : cur));
        setState((st) => ({ ...st, items: mergeItems(st.items, s.items), status: st.status === "closed" ? "closed" : s.status }));
      } catch { /* keep the live state */ }
      finally { schedule(); }
    };
    schedule();
    return () => { stopped = true; clearInterval(tick); if (pollTimer) clearTimeout(pollTimer); };
  }, [open, session, edu]);

  const finish = useCallback(async () => {
    const { session: s, state: st, finishing: busy, onDone: done } = live.current;
    if (!s || busy || !st.items.length) return;
    setFinishing(true);
    try {
      await done?.(st.items, s.id);
      await edu.consumeCapture(s.id, st.items.map((i) => i.id)).catch(() => undefined);
      await edu.closeCapture(s.id).catch(() => undefined);
      live.current.session = null;
      setSession(null);
      onClose();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setFinishing(false);
    }
  }, [edu, onClose, toast]);

  // The phone pressed Send: show what arrived for a beat, then finish.
  useEffect(() => {
    if (!autoFinish || !state.phoneDone || !state.items.length || finishing) return;
    const t = setTimeout(() => void finish(), AUTO_FINISH_MS);
    return () => clearTimeout(t);
  }, [autoFinish, state.phoneDone, state.items.length, finishing, finish]);

  const end = async () => {
    const s = session;
    live.current.session = null;
    setSession(null);
    onClose();
    if (s) await edu.closeCapture(s.id).catch(() => undefined);
  };

  const remaining = session ? session.expiresAt - now : 0;
  const expired = !!session && (state.status === "expired" || remaining <= 0);
  const closed = state.status === "closed";
  const n = state.items.length;

  const scannable = !expired && !closed;

  return (
    <Modal
      open={open} onClose={() => void end()} size="lg" title={title ?? t("title")}
      description={description ?? t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={() => void end()} data-testid="capture-end">{t("endSession")}</button>
        <button type="button" className="btn btn-primary" disabled={!n || finishing} onClick={() => void finish()} data-testid="capture-done">
          {finishing && <Spinner className="size-3.5" label={t("adding")} />}{finishing ? t("addingCount", { count: n }) : n ? t("doneWithCount", { label: doneLabel ?? cm("add"), count: n }) : (doneLabel ?? cm("add"))}
        </button>
      </>}
    >
      <div className="grid gap-6 sm:grid-cols-[216px_1fr]" data-testid="capture-sheet" data-session={session?.id}>
        <div className="mx-auto w-full max-w-[216px]">
          {/* The code sits on white in both themes so every phone camera reads it. */}
          <div className={cx("card relative grid aspect-square w-full place-items-center overflow-hidden p-3", session && "!bg-white")}>
            {session ? <Qr value={session.url} dim={!scannable} />
              : error ? <span className="tile tile-lg text-muted" aria-hidden><LearnGlyph name="camera" /></span>
                : <Skeleton className="size-full rounded-lg" />}
            {!session && !error && <span className="sr-only" role="status">{t("makingCode")}</span>}
            {session && !scannable && (
              <div className="vx-fade absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[color-mix(in_oklab,var(--float)_92%,transparent)] p-4 text-center" data-testid="capture-expired">
                <p className="text-sm font-medium">{closed ? t("sessionEnded") : t("codeExpired")}</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void start()}>{t("newCode")}</button>
              </div>
            )}
          </div>
          <div className="mt-2 flex min-h-8 items-center justify-between gap-2">
            {session && (
              <>
                <button type="button" className="btn btn-ghost btn-sm -ms-2 min-w-0" title={t("copyLink")} data-testid="capture-link"
                  onClick={async () => { if (await copyText(session.url)) toast(t("linkCopied"), "success"); }}>
                  <LearnGlyph name="copy" className="size-3.5 shrink-0" /><span className="truncate">{shortLink(session.url)}</span>
                </button>
                {scannable && <span className="badge shrink-0 tabular-nums" title={t("timeLeft")} data-testid="capture-timer">{formatRemaining(remaining)}</span>}
              </>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <ol className="grid gap-3">
            {[
              ["camera", t("step1")],
              ["link", t("step2")],
              ["upload", t("step3")],
            ].map(([g, text], i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="tile tile-sm text-muted" aria-hidden><LearnGlyph name={g!} /></span>
                <span className="pt-0.5 text-sm text-muted">{text}</span>
              </li>
            ))}
          </ol>

          {error && <div className="vx-rise mt-4" role="alert"><ErrorBox onRetry={() => void start()}>{error}</ErrorBox></div>}

          <div className="mt-6">
            <div className="mb-2 flex items-center justify-between gap-3 text-fs-13">
              <p className="flex min-w-0 items-center gap-2 font-medium">
                {n ? (state.phoneDone ? <><LearnGlyph name="check" className="vx-pop size-4 text-success" />{t("received")}</> : <><span className="dot lr-pin-active text-accent" />{t("arriving")}</>)
                  : <><span className="dot lr-pin-active text-faint-text" />{t("waiting")}</>}
              </p>
              <span className="shrink-0 tabular-nums text-muted" data-testid="capture-count">{t("count", { count: n })}</span>
            </div>
            {n ? (
              <ul className="grid grid-cols-4 gap-2 sm:grid-cols-5" aria-label={t("photosLabel")} data-testid="capture-thumbs">
                {state.items.map((it, i) => <Thumb key={it.id} item={it} index={i} />)}
              </ul>
            ) : (
              <div className="grid min-h-24 place-items-center rounded-xl bg-[var(--hover)] px-4 text-center text-fs-13 text-muted">{t("photosEmpty")}</div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function Qr({ value, dim }: { value: string; dim?: boolean }) {
  const t = useT("app.learn.capture.sheet");
  const q = qrMatrix(value);
  return (
    <svg viewBox={`0 0 ${q.viewBox} ${q.viewBox}`} role="img" aria-label={t("qrLabel")} data-testid="capture-qr" data-qr={value}
      className={cx("block size-full transition-opacity duration-[var(--t-2)]", dim && "opacity-20")} shapeRendering="crispEdges">
      <rect width={q.viewBox} height={q.viewBox} fill="#fff" />
      <path d={q.path} fill="#000" />
    </svg>
  );
}

// Thumbnails come from the bearer-protected blob route, shown from object URLs (CSP: img-src blob:).
const thumbUrls = new Map<string, Promise<string>>();
function Thumb({ item, index }: { item: CaptureItem; index: number }) {
  const t = useT("app.learn.capture.sheet");
  const { client } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let liveFlag = true;
    let p = thumbUrls.get(item.blob);
    if (!p) {
      p = eduApi(client).blob(item.blob).then((r) => r.blob()).then((b) => URL.createObjectURL(b));
      thumbUrls.set(item.blob, p);
      p.catch(() => thumbUrls.delete(item.blob));
    }
    p.then((u) => { if (liveFlag) setUrl(u); }, () => { if (liveFlag) setFailed(true); });
    return () => { liveFlag = false; };
  }, [client, item.blob]);
  return (
    <li className="vx-pop relative aspect-[3/4] overflow-hidden rounded-lg bg-[var(--hover)]" data-testid="capture-thumb">
      {url ? <img src={url} alt={t("photoAlt", { n: index + 1 })} className="vx-fade size-full object-cover" draggable={false} />
        : <span className="flex size-full items-center justify-center text-faint-text">{failed ? <LearnGlyph name="x" className="size-4" /> : <Spinner className="size-3.5" />}</span>}
      <span className="absolute bottom-1 start-1 rounded-md bg-black/60 px-1.5 text-xs font-medium tabular-nums text-white">{index + 1}</span>
    </li>
  );
}
