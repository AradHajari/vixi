"use client";
// One attachment as a chip: image thumbnail (with an upload ring) or a file row (kind glyph, middle-truncated name,
// size). Used by the composer and by the user bubble (agent A).
import { useEffect, useRef, useState } from "react";
import { fileKindOf, formatBytes, type ContentMismatch } from "@hermes/client";
import type { FileKind } from "@hermes/protocol";
import { truncateMiddle } from "../../../lib/composer";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { useKindLabel } from "../file-thumb";
import "./composer.css";

export interface FileChipProps {
  name: string;
  mime?: string;
  size?: number;
  /** Image preview (object URL or a file URL). Shown as a square thumbnail. */
  thumbUrl?: string;
  /** 0..1 (bytes acknowledged) while uploading; undefined when done. 0 before `inFlight` shows an indeterminate ring, 1 "Finishing…" (the server's last step). */
  progress?: number;
  /** The part on the wire, as fractions `[from, to]`: the ring moves toward `to` between acknowledgements. */
  inFlight?: [number, number];
  /** The bytes don't match the name (client.uploadFile onContentCheck): an amber badge, and a line once uploaded. */
  warning?: ContentMismatch;
  /** Opens the file (sent chips in the user bubble). */
  onOpen?: () => void;
  /** Upload held up by something else (Vixi still starting): this line replaces the percentage. */
  waiting?: string;
  /** Error text (true = "Upload failed"). */
  error?: string | boolean;
  onRemove?: () => void;
  onRetry?: () => void;
  className?: string;
}

const KIND_TINT: Partial<Record<FileKind, string>> = {
  pdf: "text-danger", spreadsheet: "text-success", presentation: "text-warn", image: "text-iris", video: "text-iris",
  audio: "text-iris", code: "text-accent", data: "text-accent", archive: "text-muted",
};

/** Small glyphs per kind (24-grid, 1.8 stroke, like components/app/icons.tsx). */
export function KindGlyph({ kind, className = "size-5" }: { kind: FileKind; className?: string }) {
  const doc = <path d="M7 3h7l5 5v11.5A1.5 1.5 0 0 1 17.5 21h-10A1.5 1.5 0 0 1 6 19.5v-15A1.5 1.5 0 0 1 7.5 3zM14 3v5h5" />;
  const inner: Partial<Record<FileKind, React.ReactNode>> = {
    pdf: <>{doc}<path d="M9 13.5h6M9 16.5h4" /></>,
    document: <>{doc}<path d="M9 12.5h6M9 15.5h6M9 18h3.5" /></>,
    text: <>{doc}<path d="M9 12.5h6M9 15.5h6M9 18h3.5" /></>,
    spreadsheet: <>{doc}<path d="M9 12h6v6H9zM9 15h6M12 12v6" /></>,
    presentation: <><rect x="3.5" y="4.5" width="17" height="11.5" rx="1.5" /><path d="M12 16v3.5M8.5 20h7M8 12l2.5-2.5 2 2L16 8" /></>,
    image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="9.5" r="1.6" /><path d="M20.5 15.5l-4.5-4.5-9 8.5" /></>,
    video: <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.5l5-3v9l-5-3" /></>,
    audio: <path d="M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />,
    archive: <><rect x="4" y="3.5" width="16" height="17" rx="2" /><path d="M12 3.5v2M12 7.5v2M12 11.5v2M10.5 15.5h3v3h-3z" /></>,
    code: <path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5" />,
    data: <><ellipse cx="12" cy="6" rx="7" ry="2.5" /><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" /></>,
    model3d: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5" />,
    font: <path d="M5 20L11 4h2l6 16M7.5 14h9" />,
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      {inner[kind] ?? doc}
    </svg>
  );
}

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Progress that moves between chunk acknowledgements: after an ack it advances at the speed measured for the previous
 * chunk (before the first ack: easing in) toward the chunk on the wire, stopping at 98% of it, so it never runs ahead
 * of the bytes actually sent. Reduced motion: the acknowledged value only.
 */
export function useSmoothProgress(progress: number | undefined, inFlight: [number, number] | undefined): number | undefined {
  const [shown, setShown] = useState(progress);
  const ack = useRef<{ p: number; t: number; rate: number | null; start: number } | null>(null);
  useEffect(() => {
    if (progress == null) { ack.current = null; setShown(undefined); return; }
    const now = performance.now();
    const prev = ack.current;
    if (!prev) ack.current = { p: progress, t: now, rate: null, start: now };
    else if (progress > prev.p) {
      const dt = now - prev.t;
      ack.current = { p: progress, t: now, rate: dt > 0 ? (progress - prev.p) / dt : prev.rate, start: prev.start };
    }
    setShown((s) => Math.max(s ?? 0, progress));
    if (!inFlight || reducedMotion()) return;
    const cap = inFlight[0] + (inFlight[1] - inFlight[0]) * 0.98;
    if (cap <= progress) return;
    let raf = 0;
    const tick = () => {
      const a = ack.current!;
      const el = performance.now() - a.t;
      // Measured speed when we have one; else ease toward the cap (about 2/3 of the way in 2.5 s).
      const next = a.rate ? a.p + a.rate * el : a.p + (cap - a.p) * (1 - Math.exp(-el / 2500));
      setShown((s) => Math.max(s ?? 0, Math.min(next, cap)));
      if (next < cap) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [progress, inFlight?.[0], inFlight?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  return progress == null ? undefined : shown ?? progress;
}

/** Circular upload ring. Spins while `progress` is undefined or 0 before the upload has started (`started`). */
export function ProgressRing({ progress, started, size = 22, className }: { progress?: number; started?: boolean; size?: number; className?: string }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const known = progress != null && (progress > 0 || !!started) && progress < 1;
  const p = known ? progress! : 0.28;
  return (
    <span className={cx("cmp-ring", !known && "cmp-ring-spin")} aria-hidden>
    <svg viewBox="0 0 24 24" width={size} height={size} className={className}>
      <circle cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.5" />
      <circle
        cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - p)} transform="rotate(-90 12 12)" className="cmp-ring-arc"
      />
    </svg>
    </span>
  );
}

function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  const t = useT("app.chat.chip");
  return (
    <button type="button" onClick={onRemove} aria-label={t("remove", { name })} title={t("removeTitle")} className="icon-btn icon-btn-sm cmp-ctl relative z-[1]">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M7 7l10 10M17 7L7 17" /></svg>
    </button>
  );
}

/** The warning in the chip's words: a short line and the full sentence (tooltip + screen readers). */
function useMismatch(w: ContentMismatch | undefined): { short: string; text: string } | null {
  const t = useT("app.chat.chip");
  if (!w) return null;
  const v = { ext: w.ext.toUpperCase(), dotExt: `.${w.ext}` };
  const text = {
    text: () => t("mismatchText", v), image: () => t("mismatchImage", v), pdf: () => t("mismatchPdf", v), zip: () => t("mismatchZip", v),
    ole: () => t("mismatchOle", v), media: () => t("mismatchMedia", v), binary: () => t("mismatchBinary", v),
  }[w.actual]();
  return { short: t("mismatchShort", v), text };
}

function WarnBadge({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cx("pointer-events-none absolute flex size-4 items-center justify-center rounded-full bg-warn text-[length:var(--fs-11)] font-bold leading-none text-white ring-2", className)}>!</span>
  );
}

export function FileChip({ name, mime, size, thumbUrl, progress: acked, inFlight, error, warning, waiting, onRemove, onRetry, onOpen, className }: FileChipProps) {
  const t = useT("app.chat.chip");
  const ta = useT("app.chat.attachments");
  const kindLabel = useKindLabel();
  const kind = fileKindOf(name, mime);
  const [broken, setBroken] = useState(false);
  const progress = useSmoothProgress(error ? undefined : acked, inFlight);
  const started = !!inFlight;
  const mismatch = useMismatch(warning);
  const uploading = progress != null && !error;
  const finishing = uploading && progress! >= 1;
  const errText = error ? (typeof error === "string" ? error : t("uploadFailed")) : null;
  // 1..99 while bytes are still going (0 spins before the first chunk is on the wire, 1 is "Finishing…").
  const pct = uploading && (progress! > 0 || started) && !finishing ? Math.min(99, Math.max(1, Math.floor(progress! * 100))) : null;
  // Big files (chunked): "12 MB of 50 MB" says more than a percentage.
  const bytes = uploading && started && !finishing && size && size > 8 * 1024 * 1024
    ? ta("uploadingBytes", { sent: formatBytes(Math.round(size * progress!)), total: formatBytes(size) }) : null;
  const openable = !!onOpen && !uploading && !errText;
  const state = errText ? "error" : finishing ? "finishing" : uploading ? "uploading" : "done";
  const title = errText ?? (mismatch ? `${name}\n${mismatch.text}` : name);
  const progressLabel = finishing ? t("finishing") : t("uploading", { name });
  const srWarning = mismatch && <span className="sr-only">{mismatch.text}</span>;

  const meta = errText ? t("uploadFailed")
    : finishing ? t("finishing")
    : uploading && waiting ? waiting
    : bytes ? bytes
    : pct != null ? t("uploadingPct", { pct })
    : uploading ? t("uploadingShort")
    : mismatch ? mismatch.short
    : [kindLabel(kind), formatBytes(size)].filter(Boolean).join(" · ");
  const picture = !!thumbUrl && !broken && kind === "image";
  // One look everywhere (composer, sent messages): a 44 px row with a 32 px thumb or type tile, the name, one quiet line
  // under it, and the remove button. The upload ring sits on the thumb and fades into it when the upload is done.
  return (
    <div
      className={cx("file-chip group", className)} title={title} data-testid="file-chip" data-kind={kind} data-state={state} data-warning={mismatch ? "mismatch" : undefined} data-openable={openable || undefined}
    >
      <span className={cx("file-chip-thumb", !picture && (errText ? "text-danger-text" : KIND_TINT[kind] ?? "text-muted"))}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {picture ? <img src={thumbUrl} alt="" onError={() => setBroken(true)} draggable={false} /> : !uploading && <KindGlyph kind={kind} />}
        {uploading && (
          <span role="progressbar" aria-label={progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} className="file-chip-ring" data-over={picture || undefined}>
            <ProgressRing progress={progress} started={started} size={20} />
          </span>
        )}
        {mismatch && <WarnBadge className="-end-1 -top-1 ring-bg" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block whitespace-nowrap text-fs-14 font-medium leading-[18px] text-text">{truncateMiddle(name, 22)}</span>
        {/* The reason may be cut, Retry never is: it sits outside the ellipsis (the whole reason is in the title). */}
        <span className={cx("flex min-w-0 items-baseline gap-1 text-fs-12 leading-4", errText ? "text-danger-text" : mismatch && !uploading ? "font-medium cmp-warn-text" : "text-faint-text")}>
          <span className="min-w-0 truncate" title={errText || undefined}>{meta}</span>
          {errText && onRetry && <span className="shrink-0">· <button type="button" onClick={onRetry} className="cmp-ctl relative z-[1] rounded font-medium underline underline-offset-2">{t("retry")}</button></span>}
        </span>
      </span>
      {openable && <button type="button" onClick={onOpen} aria-label={ta("open", { name })} title={ta("open", { name })} className="cmp-ctl absolute inset-0 rounded-[14px]" />}
      {srWarning}
      {onRemove && <RemoveButton name={name} onRemove={onRemove} />}
    </div>
  );
}

