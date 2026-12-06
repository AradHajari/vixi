"use client";
// Public phone capture page (`/c/<token>`, docs/education/CONTRACT.md §7). No sign-in: the token is the credential.
// Live viewfinder with page detection → shutter → auto crop + deskew (docscan) → page strip (reorder, retake,
// delete, corner adjust) → Send (upload with progress) → "Sent to your laptop". Falls back to the OS camera through
// <input type=file capture=environment> when getUserMedia isn't available or is refused.
import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { CapturePublic } from "@hermes/protocol";
import { CAPTURE_MAX_BYTES, CAPTURE_MAX_ITEMS } from "@hermes/protocol";
import { eduApi, findDocument, warpPerspective, type Quad } from "@hermes/client/edu";
import type { HermesClient } from "@hermes/client";
import { getHermes } from "@vixi/ui/lib/hermes";
import { Spinner, cx } from "@vixi/ui/components/ui";
import { LearnGlyph } from "@vixi/ui/components/learn/ui/glyphs";
import { defaultQuad, fit, hitCorner, move, moveCorner, phoneStateCopy, quadPoints, quadUsable } from "@vixi/ui/components/learn/capture/logic";

const MAX_SIDE = 2000;        // photo resolution we keep (long side)
const DETECT_SIDE = 320;      // live detection frame
const DETECT_MS = 450;
const JPEG_Q = 0.88;

interface Page {
  id: string;
  /** Full photo (≤ MAX_SIDE), kept for re-cropping. */
  photo: HTMLCanvasElement;
  quad: Quad;
  /** Whether `quad` came from detection (vs. the default inset). */
  auto: boolean;
  /** Use the whole photo instead of the crop. */
  full: boolean;
  /** Cropped result. */
  blob: Blob;
  url: string;
  status: "ready" | "uploading" | "sent" | "error";
  progress: number;
  error?: string;
}

type Phase =
  | { k: "loading" }
  | { k: "ready"; info: CapturePublic }
  | { k: "gone"; kind: "expired" | "closed" | "invalid" | "full" }
  | { k: "sent"; count: number };
type View = { k: "camera"; retake?: string } | { k: "pages" } | { k: "edit"; id: string };

let pageSeq = 0;

export function PhoneCapture({ token }: { token: string }) {
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [view, setView] = useState<View>({ k: "camera" });
  const [pages, setPages] = useState<Page[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const client = useRef<HermesClient | null>(null);

  // Session info.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const h = await getHermes();
        client.current = h.client;
        const info = await eduApi(h.client).capturePublic(token);
        if (!live) return;
        if (info.status !== "open") setPhase({ k: "gone", kind: info.status === "expired" ? "expired" : "closed" });
        else setPhase({ k: "ready", info });
      } catch (e) {
        if (!live) return;
        const st = (e as { status?: number }).status;
        setPhase({ k: "gone", kind: st === 410 ? "closed" : "invalid" });
      }
    })();
    return () => { live = false; };
  }, [token]);

  // Free object URLs on unmount.
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => () => { for (const p of pagesRef.current) URL.revokeObjectURL(p.url); }, []);

  const addPhoto = useCallback(async (photo: HTMLCanvasElement, replaceId?: string) => {
    const page = await makePage(photo);
    setPages((ps) => {
      if (replaceId) {
        const old = ps.find((p) => p.id === replaceId);
        if (old) URL.revokeObjectURL(old.url);
        return ps.map((p) => (p.id === replaceId ? page : p));
      }
      return ps.length >= CAPTURE_MAX_ITEMS ? ps : [...ps, page];
    });
    return page;
  }, []);

  const updatePage = useCallback(async (id: string, quad: Quad, full: boolean) => {
    const cur = pagesRef.current.find((p) => p.id === id);
    if (!cur) return;
    const blob = await cropToBlob(cur.photo, full ? null : quad);
    const url = URL.createObjectURL(blob);
    URL.revokeObjectURL(cur.url);
    setPages((ps) => ps.map((p) => (p.id === id ? { ...p, quad, full, blob, url, auto: false } : p)));
  }, []);

  const remove = (id: string) => setPages((ps) => {
    const p = ps.find((x) => x.id === id);
    if (p) URL.revokeObjectURL(p.url);
    return ps.filter((x) => x.id !== id);
  });

  async function send() {
    const c = client.current;
    if (!c || sending || !pages.length) return;
    setSending(true);
    setSendError(null);
    const edu = eduApi(c);
    try {
      for (const p of pages) {
        if (p.status === "sent") continue;
        setPages((ps) => ps.map((x) => (x.id === p.id ? { ...x, status: "uploading", progress: 0, error: undefined } : x)));
        try {
          await uploadWithProgress(c.opts.apiUrl, token, p.blob, (f) => setPages((ps) => ps.map((x) => (x.id === p.id ? { ...x, progress: f } : x))));
          setPages((ps) => ps.map((x) => (x.id === p.id ? { ...x, status: "sent", progress: 1 } : x)));
        } catch (e) {
          const st = (e as { status?: number }).status;
          if (st === 410) { setPhase({ k: "gone", kind: /expired/i.test(String((e as Error).message)) ? "expired" : "closed" }); return; }
          if (st === 409) { setPhase({ k: "gone", kind: "full" }); return; }
          setPages((ps) => ps.map((x) => (x.id === p.id ? { ...x, status: "error", error: (e as Error).message } : x)));
          throw e;
        }
      }
      await edu.captureDone(token).catch(() => undefined);
      setPhase({ k: "sent", count: pages.length });
    } catch (e) {
      setSendError((e as Error).message || "Couldn't send. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  if (phase.k === "loading") {
    return <Shell><div className="flex flex-1 items-center justify-center"><Spinner className="size-6 text-muted" label="Opening the camera page" /></div></Shell>;
  }
  if (phase.k === "gone") {
    const copy = phoneStateCopy(phase.kind);
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center" data-testid="capture-gone" data-kind={phase.kind}>
          <span className="flex size-14 items-center justify-center rounded-2xl bg-tool-capture-tint text-tool-capture"><LearnGlyph name={phase.kind === "full" ? "info" : "clock"} className="size-7" /></span>
          <h1 className="mt-5 text-xl font-semibold tracking-tight">{copy.title}</h1>
          <p className="mt-2 max-w-xs text-sm text-muted">{copy.body}</p>
        </div>
      </Shell>
    );
  }
  if (phase.k === "sent") {
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center" data-testid="capture-sent">
          <span className="flex size-16 items-center justify-center rounded-full bg-correct-soft text-correct motion-safe:animate-[pop_420ms_cubic-bezier(.34,1.56,.64,1)]"><LearnGlyph name="check" className="size-8" strokeWidth={2.2} /></span>
          <h1 className="mt-5 text-2xl font-semibold tracking-tight">Sent to your laptop</h1>
          <p className="mt-2 max-w-xs text-sm text-muted">{phase.count} page{phase.count === 1 ? " is" : "s are"} there now. You can close this tab.</p>
          <style>{"@keyframes pop{from{transform:scale(.6);opacity:0}to{transform:none;opacity:1}}"}</style>
        </div>
      </Shell>
    );
  }

  const info = phase.info;
  const editing = view.k === "edit" ? pages.find((p) => p.id === view.id) : undefined;
  return (
    <Shell label={info.targetLabel} dark={view.k === "camera"}>
      {view.k === "camera" && (
        <Camera
          pages={pages} retaking={!!view.retake}
          onPhoto={async (canvas) => {
            if (view.retake) { await addPhoto(canvas, view.retake); setView({ k: "pages" }); return; }
            await addPhoto(canvas);
          }}
          onFiles={async (canvases) => { for (const cv of canvases) await addPhoto(cv); setView({ k: "pages" }); }}
          onNext={() => setView({ k: "pages" })}
          onCancelRetake={() => setView({ k: "pages" })}
        />
      )}
      {view.k === "pages" && (
        <Pages
          pages={pages} sending={sending} error={sendError}
          onMove={(i, d) => setPages((ps) => move(ps, i, d))}
          onDelete={remove}
          onRetake={(id) => setView({ k: "camera", retake: id })}
          onEdit={(id) => setView({ k: "edit", id })}
          onMore={() => setView({ k: "camera" })}
          onSend={() => void send()}
        />
      )}
      {editing && (
        <CornerEditor
          page={editing}
          onCancel={() => setView({ k: "pages" })}
          onSave={async (quad, full) => { await updatePage(editing.id, quad, full); setView({ k: "pages" }); }}
        />
      )}
    </Shell>
  );
}

// ── frame ──────────────────────────────────────────────────────────────────────

function Shell({ children, label, dark }: { children: React.ReactNode; label?: string; dark?: boolean }) {
  return (
    <div className={cx("flex h-dvh flex-col overflow-hidden", dark ? "bg-black text-white" : "bg-bg text-text")} data-testid="capture-page">
      <header className={cx("flex shrink-0 items-center gap-2.5 px-4 pb-2 pt-[max(12px,env(safe-area-inset-top))]", dark ? "absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent" : "")}>
        <span className="flex size-7 items-center justify-center rounded-lg bg-tool-capture-tint text-tool-capture"><LearnGlyph name="camera" className="size-4" /></span>
        <span className="text-[15px] font-semibold tracking-tight">Vixi AI</span>
        {label && (
          <span className={cx("ml-auto max-w-[62%] truncate rounded-full px-3 py-1 text-xs", dark ? "bg-white/15 text-white/90 backdrop-blur" : "bg-surface-2 text-muted")} data-testid="capture-target">
            Sending to: {label.replace(/^Your chat$/, "your chat")}
          </span>
        )}
      </header>
      <main id="main" className="relative flex min-h-0 flex-1 flex-col">{children}</main>
    </div>
  );
}

// ── camera ─────────────────────────────────────────────────────────────────────

function Camera({ pages, retaking, onPhoto, onFiles, onNext, onCancelRetake }: {
  pages: Page[]; retaking: boolean;
  onPhoto: (c: HTMLCanvasElement) => Promise<void>; onFiles: (cs: HTMLCanvasElement[]) => Promise<void>;
  onNext: () => void; onCancelRetake: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [cam, setCam] = useState<"starting" | "live" | "unavailable">("starting");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [quad, setQuad] = useState<Quad | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setCam("unavailable"); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = video.current!;
        v.srcObject = stream;
        await v.play().catch(() => undefined);
        const ready = () => { if (v.videoWidth) { setSize({ w: v.videoWidth, h: v.videoHeight }); setCam("live"); } };
        if (v.readyState >= 1) ready(); else v.onloadedmetadata = ready;
      } catch {
        setCam("unavailable");
      }
    })();
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  // Live page detection on a small frame.
  useEffect(() => {
    if (cam !== "live") return;
    const small = document.createElement("canvas");
    const t = setInterval(() => {
      const v = video.current;
      if (!v || !v.videoWidth || document.hidden) return;
      const f = fit(v.videoWidth, v.videoHeight, DETECT_SIDE);
      small.width = f.w; small.height = f.h;
      const ctx = small.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, f.w, f.h);
      const det = findDocument(ctx.getImageData(0, 0, f.w, f.h), { maxSide: 200 });
      setQuad(det && det.confidence > 0.25 ? (det.quad.map((p) => ({ x: p.x / f.scale, y: p.y / f.scale })) as Quad) : null);
    }, DETECT_MS);
    return () => clearInterval(t);
  }, [cam]);

  const shoot = async () => {
    const v = video.current;
    if (!v || !v.videoWidth || busy) return;
    setBusy(true);
    setFlash(true);
    setTimeout(() => setFlash(false), 140);
    try {
      const f = fit(v.videoWidth, v.videoHeight, MAX_SIDE);
      const c = document.createElement("canvas");
      c.width = f.w; c.height = f.h;
      c.getContext("2d")!.drawImage(v, 0, 0, f.w, f.h);
      navigator.vibrate?.(12);
      await onPhoto(c);
    } finally { setBusy(false); }
  };

  const full = pages.length >= CAPTURE_MAX_ITEMS && !retaking;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
        <video ref={video} playsInline muted autoPlay className={cx("absolute inset-0 size-full object-cover", cam !== "live" && "opacity-0")} data-testid="viewfinder" />
        {cam === "live" && size && (
          <svg viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
            {quad && <polygon points={quadPoints(quad)} fill="rgba(120,178,255,0.16)" stroke="#a1c9ff" strokeWidth={Math.max(3, size.w / 300)} strokeLinejoin="round" style={{ transition: "all 300ms ease" }} />}
          </svg>
        )}
        {cam === "live" && (
          <p className="absolute inset-x-0 top-[calc(env(safe-area-inset-top)+56px)] text-center" aria-live="polite">
            <span className="rounded-full bg-black/55 px-3 py-1 text-xs text-white/90 backdrop-blur" data-testid="detect-status">{quad ? "Page found · hold steady" : "Point at a page"}</span>
          </p>
        )}
        {flash && <div className="absolute inset-0 bg-white/70" aria-hidden />}
        {cam === "starting" && <div className="absolute inset-0 flex items-center justify-center"><Spinner className="size-6 text-white/70" label="Starting the camera" /></div>}
        {cam === "unavailable" && <Fallback onFiles={onFiles} />}
      </div>

      {/* Bottom bar: strip, shutter, next */}
      <div className="shrink-0 bg-black px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center">
          <div className="flex items-center">
            {retaking ? (
              <button type="button" onClick={onCancelRetake} className="rounded-full px-3 py-2 text-sm text-white/80">Cancel</button>
            ) : pages.length ? (
              <button type="button" onClick={onNext} className="relative size-12 overflow-hidden rounded-lg border-2 border-white/80" aria-label={`Review ${pages.length} page${pages.length === 1 ? "" : "s"}`} data-testid="strip-preview">
                <img src={pages[pages.length - 1]!.url} alt="" className="size-full object-cover" />
                <span className="absolute -right-0 -top-0 rounded-bl-md bg-tool-capture px-1.5 text-[11px] font-semibold tabular-nums text-black">{pages.length}</span>
              </button>
            ) : (
              <PickButton onFiles={onFiles} />
            )}
          </div>
          <button type="button" onClick={() => void shoot()} disabled={cam !== "live" || busy || full} data-testid="shutter"
            aria-label={retaking ? "Retake photo" : "Take photo"}
            className="flex size-[74px] items-center justify-center rounded-full border-[3px] border-white/90 transition active:scale-95 disabled:opacity-40">
            <span className={cx("size-[58px] rounded-full bg-white transition", busy && "scale-90 opacity-80")} />
          </button>
          <div className="flex justify-end">
            {pages.length > 0 && !retaking && (
              <button type="button" onClick={onNext} className="rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-black" data-testid="capture-next">
                Next <span className="tabular-nums">({pages.length})</span>
              </button>
            )}
          </div>
        </div>
        <p className="mt-2 text-center text-[11px] text-white/55">{full ? "That's 30 photos, the most for one session." : retaking ? "Retake this page" : "Take a photo of each page"}</p>
      </div>
    </div>
  );
}

/** Camera refused / not available: the OS camera through a file input. */
function Fallback({ onFiles }: { onFiles: (cs: HTMLCanvasElement[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-bg px-8 text-center text-text" data-testid="camera-fallback">
      <span className="flex size-14 items-center justify-center rounded-2xl bg-tool-capture-tint text-tool-capture"><LearnGlyph name="camera" className="size-7" /></span>
      <h1 className="mt-5 text-xl font-semibold tracking-tight">Use your camera app</h1>
      <p className="mt-2 max-w-xs text-sm text-muted">This browser can’t show a live camera here. Take the photos with your camera instead; you can still crop and reorder them.</p>
      <label className={cx("mt-6 inline-flex cursor-pointer items-center gap-2 rounded-full bg-text px-6 py-3 text-[15px] font-medium text-bg", busy && "opacity-60")}>
        {busy ? <Spinner className="size-4" /> : <LearnGlyph name="camera" className="size-5" />}Take photos
        <input type="file" accept="image/*" capture="environment" multiple className="sr-only" data-testid="fallback-input" disabled={busy}
          onChange={async (e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ""; if (!fs.length) return; setBusy(true); try { await onFiles(await filesToCanvases(fs)); } finally { setBusy(false); } }} />
      </label>
    </div>
  );
}

/** Small "choose from photos" button next to the shutter. */
function PickButton({ onFiles }: { onFiles: (cs: HTMLCanvasElement[]) => Promise<void> }) {
  return (
    <label className="flex size-12 cursor-pointer items-center justify-center rounded-lg border border-white/30 text-white/80" aria-label="Choose photos" title="Choose photos">
      <LearnGlyph name="upload" className="size-5" />
      <input type="file" accept="image/*" multiple className="sr-only" data-testid="pick-input"
        onChange={async (e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ""; if (fs.length) await onFiles(await filesToCanvases(fs)); }} />
    </label>
  );
}

// ── pages ──────────────────────────────────────────────────────────────────────

function Pages({ pages, sending, error, onMove, onDelete, onRetake, onEdit, onMore, onSend }: {
  pages: Page[]; sending: boolean; error: string | null;
  onMove: (i: number, d: -1 | 1) => void; onDelete: (id: string) => void; onRetake: (id: string) => void; onEdit: (id: string) => void;
  onMore: () => void; onSend: () => void;
}) {
  const sent = pages.filter((p) => p.status === "sent").length;
  const total = pages.length;
  const overall = total ? pages.reduce((s, p) => s + (p.status === "sent" ? 1 : p.status === "uploading" ? p.progress : 0), 0) / total : 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-2">
        <h1 className="text-xl font-semibold tracking-tight">{total ? `${total} page${total === 1 ? "" : "s"}` : "No pages yet"}</h1>
        <p className="mt-0.5 text-sm text-muted">Check the crops, put them in order, then send.</p>
        {!total && (
          <button type="button" onClick={onMore} className="mt-6 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border py-10 text-sm text-muted">
            <LearnGlyph name="camera" className="size-6" />Take a photo
          </button>
        )}
        <ol className="mt-4 grid grid-cols-2 gap-3" data-testid="page-strip">
          {pages.map((p, i) => (
            <li key={p.id} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-surface" data-testid="page" data-status={p.status}>
              <button type="button" onClick={() => !sending && onEdit(p.id)} className="relative aspect-[3/4] w-full bg-surface-2" aria-label={`Adjust the corners of page ${i + 1}`} disabled={sending}>
                <img src={p.url} alt={`Page ${i + 1}`} className="size-full object-contain" />
                <span className="absolute left-2 top-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">{i + 1}</span>
                {!p.full && <span className="absolute right-2 top-2 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] text-white/90">{p.auto ? "Auto crop" : "Cropped"}</span>}
                {p.status === "uploading" && (
                  <span className="absolute inset-x-2 bottom-2 h-1.5 overflow-hidden rounded-full bg-black/30" role="progressbar" aria-label={`Uploading page ${i + 1}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.progress * 100)}>
                    <span className="block h-full rounded-full bg-tool-capture transition-[width]" style={{ width: `${Math.round(p.progress * 100)}%` }} />
                  </span>
                )}
                {p.status === "sent" && <span className="absolute bottom-2 right-2 flex size-6 items-center justify-center rounded-full bg-correct text-white"><LearnGlyph name="check" className="size-3.5" strokeWidth={2.4} /></span>}
                {p.status === "error" && <span className="absolute inset-x-2 bottom-2 rounded-md bg-wrong px-1.5 py-0.5 text-[11px] text-white">Didn’t send</span>}
              </button>
              {!sending && p.status !== "sent" && (
                <div className="flex items-center justify-between gap-1 px-1.5 py-1.5">
                  <IconBtn label={`Move page ${i + 1} left`} glyph="back" onClick={() => onMove(i, -1)} disabled={i === 0} />
                  <IconBtn label={`Move page ${i + 1} right`} glyph="next" onClick={() => onMove(i, 1)} disabled={i === pages.length - 1} />
                  <IconBtn label={`Retake page ${i + 1}`} glyph="retry" onClick={() => onRetake(p.id)} />
                  <IconBtn label={`Delete page ${i + 1}`} glyph="trash" onClick={() => onDelete(p.id)} danger />
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>
      <div className="shrink-0 border-t border-border bg-surface px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
        {error && <p role="alert" className="mb-2 text-center text-sm text-wrong">{error}</p>}
        {sending && (
          <div className="mb-3">
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-tool-capture transition-[width]" style={{ width: `${Math.round(overall * 100)}%` }} /></div>
            <p className="mt-1.5 text-center text-xs text-muted" aria-live="polite">Sending {Math.min(sent + 1, total)} of {total}…</p>
          </div>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={onMore} disabled={sending || total >= CAPTURE_MAX_ITEMS} className="flex-1 rounded-full border border-border bg-surface px-4 py-3 text-[15px] font-medium disabled:opacity-50" data-testid="add-more">
            Add more
          </button>
          <button type="button" onClick={onSend} disabled={sending || !total} className="flex flex-[1.4] items-center justify-center gap-2 rounded-full bg-text px-4 py-3 text-[15px] font-semibold text-bg disabled:opacity-50" data-testid="capture-send">
            {sending ? <Spinner className="size-4" label="Sending" /> : <LearnGlyph name="upload" className="size-4" />}
            {sending ? "Sending…" : error ? "Try again" : `Send ${total || ""} to laptop`.replace("  ", " ")}
          </button>
        </div>
      </div>
    </div>
  );
}

function IconBtn({ label, glyph, onClick, disabled, danger }: { label: string; glyph: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={cx("flex size-10 items-center justify-center rounded-xl text-muted transition hover:bg-surface-2 disabled:opacity-30", danger && "hover:text-wrong")}>
      <LearnGlyph name={glyph} className="size-[18px]" />
    </button>
  );
}

// ── corner editor ──────────────────────────────────────────────────────────────

function CornerEditor({ page, onCancel, onSave }: { page: Page; onCancel: () => void; onSave: (q: Quad, full: boolean) => Promise<void> }) {
  const w = page.photo.width, h = page.photo.height;
  // Nothing detected: start the handles just inside the photo so they're easy to grab.
  const [quad, setQuad] = useState<Quad>(page.auto || !page.full ? page.quad : defaultQuad(w, h, 0.06));
  // A page saved uncropped (nothing detected) has the whole-photo quad, so handles start on the photo's corners.
  const [full, setFull] = useState(page.full && page.auto);
  const [drag, setDrag] = useState(-1);
  const [saving, setSaving] = useState(false);
  const [src] = useState(() => page.photo.toDataURL("image/jpeg", 0.85));
  const svg = useRef<SVGSVGElement>(null);
  const toImg = (e: RPointerEvent) => {
    const m = svg.current?.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: pt.x, y: pt.y };
  };
  const handle = Math.max(w, h) / 22;
  const ok = quadUsable(quad, w, h);
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-black text-white" data-testid="corner-editor" role="dialog" aria-label="Adjust the corners">
      <div className="flex shrink-0 items-center justify-between px-3 pb-2 pt-[max(12px,env(safe-area-inset-top))]">
        <button type="button" onClick={onCancel} className="rounded-full px-3 py-2 text-sm text-white/80">Cancel</button>
        <p className="text-sm font-medium">Adjust corners</p>
        <button type="button" disabled={saving || (!full && !ok)} onClick={async () => { setSaving(true); try { await onSave(quad, full); } finally { setSaving(false); } }}
          className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-black disabled:opacity-50" data-testid="corner-save">{saving ? "Saving…" : "Done"}</button>
      </div>
      <div className="relative min-h-0 flex-1 touch-none select-none p-4">
        <svg ref={svg} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" className="size-full"
          onPointerMove={(e) => { if (drag >= 0 && !full) setQuad((q) => moveCorner(q, drag, toImg(e), w, h)); }}
          onPointerUp={() => setDrag(-1)} onPointerCancel={() => setDrag(-1)}
          onPointerDown={(e) => { if (full) return; const i = hitCorner(quad, toImg(e), handle * 1.6); if (i >= 0) { setDrag(i); (e.target as Element).setPointerCapture?.(e.pointerId); } }}>
          <image href={src} width={w} height={h} />
          {!full && (
            <>
              <path d={`M0 0H${w}V${h}H0Z M${quadPoints(quad).split(" ").join(" L")}Z`} fill="rgba(0,0,0,0.5)" fillRule="evenodd" />
              <polygon points={quadPoints(quad)} fill="none" stroke={ok ? "#a1c9ff" : "#ff7b7b"} strokeWidth={Math.max(3, w / 260)} strokeLinejoin="round" />
              {quad.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={handle / 2} fill={drag === i ? "#a1c9ff" : "#fff"} stroke="#1f5fb8" strokeWidth={Math.max(2, w / 400)} data-corner={i} style={{ cursor: "grab" }} />
              ))}
            </>
          )}
        </svg>
      </div>
      <div className="flex shrink-0 items-center justify-center gap-2 px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-2">
        <button type="button" onClick={() => setQuad(defaultQuad(w, h, 0))} disabled={full} className="rounded-full border border-white/25 px-4 py-2 text-sm text-white/85 disabled:opacity-40">Whole photo edges</button>
        <button type="button" onClick={() => setFull((f) => !f)} aria-pressed={full} className={cx("rounded-full border px-4 py-2 text-sm", full ? "border-white bg-white text-black" : "border-white/25 text-white/85")}>
          {full ? "Using full photo" : "Don’t crop"}
        </button>
      </div>
      {!full && !ok && <p className="pb-3 text-center text-xs text-[#ff9b9b]">Drag the corners onto the page’s corners.</p>}
    </div>
  );
}

// ── image helpers (DOM) ───────────────────────────────────────────────────────

async function makePage(photo: HTMLCanvasElement): Promise<Page> {
  const ctx = photo.getContext("2d", { willReadFrequently: true })!;
  const det = findDocument(ctx.getImageData(0, 0, photo.width, photo.height));
  const quad = det && det.confidence > 0.2 && quadUsable(det.quad, photo.width, photo.height, 0.15) ? det.quad : defaultQuad(photo.width, photo.height, 0);
  const auto = !!det && quad === det.quad;
  // No page found: keep the whole photo (the user can still crop by hand).
  const blob = await cropToBlob(photo, auto ? quad : null);
  return { id: `p${++pageSeq}`, photo, quad, auto, full: !auto, blob, url: URL.createObjectURL(blob), status: "ready", progress: 0 };
}

async function cropToBlob(photo: HTMLCanvasElement, quad: Quad | null): Promise<Blob> {
  let out = photo;
  if (quad) {
    const src = photo.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, photo.width, photo.height);
    const warped = warpPerspective(src, quad, undefined, undefined, MAX_SIDE);
    out = document.createElement("canvas");
    out.width = warped.width; out.height = warped.height;
    out.getContext("2d")!.putImageData(new ImageData(warped.data as Uint8ClampedArray<ArrayBuffer>, warped.width, warped.height), 0, 0);
  }
  let q = JPEG_Q;
  for (;;) {
    const b = await new Promise<Blob | null>((res) => out.toBlob(res, "image/jpeg", q));
    if (!b) throw new Error("Couldn't encode the photo.");
    if (b.size <= CAPTURE_MAX_BYTES || q < 0.4) return b;
    q -= 0.15;
  }
}

async function filesToCanvases(files: File[]): Promise<HTMLCanvasElement[]> {
  const out: HTMLCanvasElement[] = [];
  for (const f of files) {
    if (!f.type.startsWith("image/") && !/\.(heic|heif|jpe?g|png|webp)$/i.test(f.name)) continue;
    try {
      const bmp = await createImageBitmap(f, { imageOrientation: "from-image" } as ImageBitmapOptions);
      const s = fit(bmp.width, bmp.height, MAX_SIDE);
      const c = document.createElement("canvas");
      c.width = s.w; c.height = s.h;
      c.getContext("2d")!.drawImage(bmp, 0, 0, s.w, s.h);
      bmp.close?.();
      out.push(c);
    } catch { /* unreadable (e.g. HEIC on a browser without it): skip */ }
  }
  return out;
}

/** POST /v1/capture/t/:token/items with upload progress (fetch can't report it). Rejects with {status, message}. */
function uploadWithProgress(apiUrl: string, token: string, blob: Blob, onProgress: (f: number) => void): Promise<{ itemId: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", `${apiUrl}/v1/capture/t/${encodeURIComponent(token)}/items`);
    x.setRequestHeader("content-type", "image/jpeg");
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      let body: { itemId?: string; error?: { message?: string; code?: string }; message?: string } = {};
      try { body = JSON.parse(x.responseText || "{}"); } catch { /* not json */ }
      if (x.status >= 200 && x.status < 300 && body.itemId) resolve({ itemId: body.itemId });
      else reject(Object.assign(new Error(body.error?.message ?? body.message ?? `Upload failed (${x.status}).`), { status: x.status }));
    };
    x.onerror = () => reject(Object.assign(new Error("Couldn't reach Vixi AI. Check your connection and try again."), { status: 0 }));
    x.send(blob);
  });
}
