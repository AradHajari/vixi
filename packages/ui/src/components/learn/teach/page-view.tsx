"use client";
// A student's page (blob image) with page-anchored pins: rubric items (accent) and adjustments (warn amber). Images come
// from signed blob URLs fetched into blob: URLs (the /app CSP allows blob: images, not the API origin).
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { SubmissionPage } from "@hermes/protocol";
import type { EduApi } from "@hermes/client/edu";
import { Skeleton, Spinner, cx } from "../../ui";
import { useT } from "../../i18n/provider";
import { LearnGlyph, useEdu } from "../ui";

export interface Pin { key: string; label: string; box: [number, number, number, number]; tone: "item" | "adjust"; title: string }

const cache = new Map<string, Promise<string>>();
/** Resolved blob URLs by key: lets a page that was already prefetched render its image on the very first render. */
const resolved = new Map<string, string>();
export const isPdfPage = (p: Pick<SubmissionPage, "blob">) => /\.pdf$/i.test(p.blob);

/** blob: URL for a page, fetched once per key for the tab's lifetime (a failed fetch leaves the cache to retry). */
function loadPage(edu: EduApi, page: Pick<SubmissionPage, "blob" | "url">): Promise<string> {
  const key = page.blob;
  let p = cache.get(key);
  if (!p) {
    p = (page.url ? fetch(page.url).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r; }) : edu.blob(key))
      .then((r) => r.blob()).then((b) => { const u = URL.createObjectURL(b); resolved.set(key, u); return u; });
    p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
    cache.set(key, p);
  }
  return p;
}

/** Warms the cache for pages about to be shown (the next / previous student): image pages only, at most 4. */
export function prefetchPages(edu: EduApi, pages: SubmissionPage[]): void {
  for (const page of pages.filter((x) => !isPdfPage(x)).slice(0, 4)) loadPage(edu, page).catch(() => undefined);
}

/** blob: URL for a submission page (cached per key for the tab's lifetime); `retry` refetches after an error. */
export function usePageUrl(page: Pick<SubmissionPage, "blob" | "url"> | null): { url: string | null; error: boolean; retry: () => void } {
  const edu = useEdu();
  const [state, setState] = useState<{ key: string | null; url: string | null; error: boolean }>({ key: null, url: null, error: false });
  const [nonce, setNonce] = useState(0);
  const key = page?.blob ?? null;
  useEffect(() => {
    if (!page || !key) return;
    let live = true;
    loadPage(edu, page).then((url) => { if (live) setState({ key, url, error: false }); }, () => { if (live) setState({ key, url: null, error: true }); });
    return () => { live = false; };
  }, [key, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => {
    if (key) { cache.delete(key); resolved.delete(key); }
    setState({ key: null, url: null, error: false });
    setNonce((n) => n + 1);
  }, [key]);
  // A prefetched page is read synchronously during render, so switching to it never passes through a loading frame.
  if (state.key === key) return { url: state.url, error: state.error, retry };
  return { url: key ? resolved.get(key) ?? null : null, error: false, retry };
}

export function PageView({ page, index, pins = [], region, activePin, onPin, onPlace, className, alt, fit = false }: {
  page: SubmissionPage; index: number; pins?: Pin[]; region?: [number, number, number, number] | null; activePin?: string | null;
  onPin?: (key: string) => void; onPlace?: (box: [number, number, number, number]) => void; className?: string; alt: string;
  /** Cap the height to the viewport (width follows the page's aspect ratio) so the whole page is visible. */
  fit?: boolean;
}) {
  const t = useT("app.learn.teach.page");
  const tc = useT("app.common");
  const { url, error: fetchError, retry } = usePageUrl(page);
  // The blob URL can arrive before the image has decoded: keep the loading state until <img> reports it is drawn, and
  // end it in the error state when the browser cannot decode the blob (corrupt upload, HEIC in Chrome). Both are keyed
  // by URL, so a retry (a fresh blob URL) starts clean.
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = !!url && loaded === url;
  const error = fetchError || (!!url && failed === url);
  const ratio = page.w && page.h ? `${page.w} / ${page.h}` : "8.5 / 11";
  if (isPdfPage(page)) {
    return (
      <div className={cx("card flex aspect-[8.5/11] flex-col items-center justify-center gap-3 text-sm text-muted", className)}>
        <span aria-hidden className="tile tile-lg"><LearnGlyph name="doc" /></span>
        <span>{t("pdfPage", { n: index + 1 })}</span>
        {url && <a className="btn btn-secondary btn-sm" href={url} target="_blank" rel="noreferrer">{t("openPdf")}</a>}
      </div>
    );
  }
  const place = (e: MouseEvent<HTMLDivElement>) => {
    if (!onPlace) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const w = 0.22, h = 0.06;
    onPlace([round(clamp(x - w / 2, 0, 1 - w)), round(clamp(y - h / 2, 0, 1 - h)), w, h]);
  };
  return (
    <div className={cx("relative overflow-hidden rounded-2xl border border-border transition-colors duration-[var(--t-2)]", shown ? "bg-doc-paper" : "bg-[var(--hover)]", fit && "mx-auto w-full", onPlace && "cursor-crosshair", className)}
      style={{ aspectRatio: ratio, ...(fit ? { maxWidth: `min(100%, calc((100dvh - 190px) * ${page.w && page.h ? page.w / page.h : 8.5 / 11}))` } : {}) }}
      role={onPlace ? "button" : undefined} tabIndex={onPlace ? 0 : undefined} onKeyDown={onPlace ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPlace([0.39, 0.47, 0.22, 0.06]); } } : undefined}
      onClick={place} data-testid="page-view" aria-busy={!shown && !error}>
      {url && <img src={url} alt={alt} onLoad={() => setLoaded(url)} onError={() => setFailed(url)} draggable={false}
        className={cx("absolute inset-0 size-full select-none object-contain transition-opacity duration-[var(--t-2)]", shown ? "opacity-100" : "opacity-0")} />}
      {error ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-muted" data-testid="page-error">
          <span>{t("loadError")}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={(e) => { e.stopPropagation(); retry(); }}>{tc("retry")}</button>
        </div>
      ) : !shown && (
        <>
          <Skeleton className="absolute inset-0 rounded-none" />
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-faint-text" data-testid="page-loading">
            <Spinner className="size-5" label={t("loading", { n: index + 1 })} />
            <span aria-hidden className="text-xs">{t("loading", { n: index + 1 })}</span>
          </div>
        </>
      )}
      {region && (
        <div aria-hidden className="pointer-events-none absolute rounded-md border border-dashed border-accent/60"
          // A tint, never an opaque fill: the student's handwriting under the answer area must stay readable.
          style={{ left: pct(region[0]), top: pct(region[1]), width: pct(region[2]), height: pct(region[3]), background: "color-mix(in srgb, var(--accent) 6%, transparent)" }} />
      )}
      {pins.map((p) => {
        const active = activePin === p.key;
        const color = p.tone === "item" ? "var(--accent)" : "var(--warn)";
        return (
          <button key={p.key} type="button" title={p.title} aria-label={t("pin", { label: p.label, title: p.title })} aria-pressed={active} data-testid="pin"
            onClick={(e) => { e.stopPropagation(); onPin?.(p.key); }}
            className={cx("absolute rounded-md border-2 transition-[background-color,opacity] duration-[var(--t-2)]", active ? "lr-pin-active" : "opacity-90 hover:opacity-100")}
            style={{ left: pct(p.box[0]), top: pct(p.box[1]), width: pct(p.box[2]), height: pct(p.box[3]), borderColor: color, background: active ? `color-mix(in srgb, ${color} 22%, transparent)` : `color-mix(in srgb, ${color} 8%, transparent)` }}>
            <span className="absolute -start-2 -top-2.5 flex size-5 items-center justify-center rounded-full text-xs font-semibold text-white shadow-[var(--e-1)]" style={{ background: color }}>{p.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Small page thumbnail (submission lists, page assignment). */
export function PageThumb({ page, index, className }: { page: SubmissionPage; index: number; className?: string }) {
  const t = useT("app.learn.teach.page");
  const { url } = usePageUrl(page);
  return (
    <div className={cx("relative overflow-hidden rounded-lg border border-border bg-doc-paper", className)} style={{ aspectRatio: page.w && page.h ? `${page.w} / ${page.h}` : "8.5 / 11" }}>
      {isPdfPage(page) ? <div className="absolute inset-0 flex items-center justify-center bg-[var(--hover)] text-xs font-medium text-muted">{t("pdf")}</div>
        : url ? <img src={url} alt={t("pageN", { n: index + 1 })} className="absolute inset-0 size-full object-cover" draggable={false} /> : <Skeleton className="absolute inset-0 rounded-none" />}
    </div>
  );
}

const pct = (n: number) => `${n * 100}%`;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
