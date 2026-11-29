"use client";
// Chat markdown: GFM, soft line breaks (a single newline is a line break, as in chat), math (KaTeX), highlighted code blocks, callouts, footnotes, images and file cards. Streaming:
// the text is split into top-level blocks and every finished block is memoized, so only the growing tail re-renders;
// blocks that arrive while streaming fade their new words in, and a soft caret sits at the end. Safe by default
// (no raw HTML; URLs go through safeUrl).
import "katex/dist/katex.min.css";
import "./markdown.css";
import { Fragment, Suspense, createContext, lazy, memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import { remarkDeflist } from "./markdown/deflist";
import { hermesDownloadId, hermesFileId, hermesTitleId } from "@hermes/client";
import { classifyImageSrc, safeExternalHref } from "../../lib/image-src";
import { parseEduLink } from "@hermes/protocol";
// Charts and graphs (the edu engine) load with the first reply that has one (QA #99).
const GraphBlock = lazy(async () => ({ default: (await import("../learn/graph/graph-block")).GraphBlock }));
// Mermaid diagrams (the engine is large) load with the first reply that has one.
const MermaidBlock = lazy(async () => ({ default: (await import("./markdown/mermaid-block")).MermaidBlock }));
import { lazyPart } from "../lazy-part";
// Study cards (quiz, deck, grading...) load with the first reply that links one (sf3-bundle).
const EduLinkCard = lazyPart(async () => (await import("../learn/chat/edu-cards")).EduLinkCard, <Skeleton className="h-24 w-full rounded-[12px]" />);
import { splitReply } from "../learn/chat/split";
import { ChatLink } from "../learn/overlay/link";
import { eduHref } from "../learn/lib";
import { useT } from "../i18n/provider";
import { Skeleton, copyText, cx } from "../ui";
import { DownloadCard, TitleCardView } from "./media-cards";
import { pageOfLink } from "./viewer/paper";
import { PageCite } from "./page-cite";
import { cardIdsOf } from "./chat/files-tray";
import { linkPageCites, mentionedFigures, singlePdfId } from "../../lib/page-cites";
import { FileCard, ImageViewer, PaperSlot, ReplyCtx, useFileMeta, useFileMetaState, useFileUrl, useResolvedFile, type ViewerImage } from "./files-ui";
import {
  autoClose, collectDefinitions, guessDiagramHeight, footnoteSlug, isExternalHref, languageLabel, mediaPathOf, normalizeMarkdown, safeUrl,
  splitBlocks, withDefinitions, wrapBareChem, type CalloutKind,
} from "./markdown/parse";
import { needsHeavy, useHeavy, type HeavyPlugins } from "./markdown/heavy";
import { rehypeCallouts, rehypeCaret, rehypeCodeLines, rehypeMathPunct, rehypeMathWrap, rehypeWords, textOf, type HNode } from "./markdown/rehype";

// ---------------------------------------------------------------- context

interface MdCtxValue {
  prefix: string;
  fnNumber: (slug: string) => number | null;
  openImage: (img: HTMLImageElement) => void;
  /** A document being previewed (a user's or Vixi's .md file), not a chat reply: file, media and study links stay
   *  plain text and only inline `data:` images load, so opening a preview never resolves, copies or fetches anything. */
  document: boolean;
}
const MdCtx = createContext<MdCtxValue>({ prefix: "", fnNumber: () => null, openImage: () => undefined, document: false });
/** Per block: is it the streaming tail; is it the footnotes section. */
const TaskLabel = createContext("");
const BlockCtx = createContext<{ tail: boolean; footnotes: boolean; fileRow: boolean; open: boolean }>({ tail: false, footnotes: false, fileRow: false, open: false });

const reduceMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function scrollToId(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "center" });
  el.classList.remove("md-flash");
  void el.offsetWidth;
  el.classList.add("md-flash");
  setTimeout(() => el.classList.remove("md-flash"), 1400);
}

// ---------------------------------------------------------------- small glyphs

const Svg = ({ children, className, sw = 1.7 }: { children: ReactNode; className?: string; sw?: number }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const CopyIcon = () => <Svg className="md-i md-i-copy"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></Svg>;
const CheckIcon = () => <Svg className="md-i md-i-check" sw={2}><path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>;

function CopyButton({ text, label, className }: { text: () => string; label: string; className?: string }) {
  const tc = useT("app.common");
  const [done, setDone] = useState(false);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <button
      type="button" className={cx("md-btn", className)} data-done={done || undefined} aria-label={done ? tc("copied") : label} title={label}
      onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(text())) {
          setDone(true);
          if (t.current) clearTimeout(t.current);
          t.current = setTimeout(() => setDone(false), 1600);
        }
      }}
    >
      <span className="md-swap"><CopyIcon /><CheckIcon /></span>
      <span className="md-btn-label">{done ? tc("copied") : tc("copy")}</span>
    </button>
  );
}

const CALLOUT: Record<CalloutKind, { icon: ReactNode }> = {
  note: { icon: <Svg><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5M12 7.8v.1" /></Svg> },
  tip: { icon: <Svg><path d="M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2v.2h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3.5z" /></Svg> },
  important: { icon: <Svg><path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z" /><path d="M12 7.8v4M12 14.2v.1" /></Svg> },
  warning: { icon: <Svg><path d="M10.3 4.6L2.9 17.5a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z" /><path d="M12 9.5v4.5M12 17v.1" /></Svg> },
  details: { icon: <Svg><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" /><path d="M14 3.5v5h5M9 13h6M9 17h4" /></Svg> },
  caution: { icon: <Svg><path d="M8.4 3.5h7.2l5 5v7l-5 5H8.4l-5-5v-7z" /><path d="M12 8v4.5M12 15.8v.1" /></Svg> },
};

// ---------------------------------------------------------------- code

const COLLAPSE_AT = 28;

function CodeBlock({ raw, lang, lines, title, diff, children }: { raw: string; lang: string; lines: number; title?: string; diff?: boolean; children: ReactNode }) {
  const t = useT("app.markdown");
  const { tail } = useContext(BlockCtx);
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const long = lines > COLLAPSE_AT;
  const collapsed = long && !expanded;
  const label = languageLabel(lang) || t("code");

  // A long block that is still streaming shows its newest lines (like a terminal); once done it rests at the top.
  useLayoutEffect(() => {
    const pre = preRef.current;
    if (!pre || !collapsed) return;
    if (tail) pre.scrollTop = pre.scrollHeight;
    else pre.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
  }, [collapsed, tail, raw]);

  const toggle = () => {
    const pre = preRef.current;
    if (!pre || reduceMotion()) { setExpanded((v) => !v); return; }
    const from = pre.getBoundingClientRect().height;
    setExpanded((v) => !v);
    requestAnimationFrame(() => {
      const to = pre.getBoundingClientRect().height;
      pre.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
  };

  return (
    <div className="md-code" data-diff={diff || undefined} data-titled={title || undefined} data-wrap={wrap || undefined} data-numbered={lines > 3 || undefined} data-collapsed={collapsed || undefined} data-tail={(tail && collapsed) || undefined}
      style={{ "--md-gw": `${String(lines).length + 1.6}ch` } as React.CSSProperties}>
      <div className="md-code-head">
        {title
          ? <span className="md-code-lang md-code-file" title={title}><Svg className="md-i"><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" /><path d="M14 3.5v5h5" /></Svg><bdi>{title}</bdi>{lang && <em>{label}</em>}</span>
          : <span className="md-code-lang">{label}</span>}
        <span className="md-code-actions">
          <button type="button" className="md-btn" aria-pressed={wrap} onClick={() => setWrap((w) => !w)} title={wrap ? t("noWrap") : t("wrap")} aria-label={t("wrap")}>
            <Svg className="md-i"><path d="M4 6.5h16M4 12h13a3 3 0 0 1 0 6h-4M4 17.5h5" /><path d="M14.5 15.8L12.5 18l2 2.2" /></Svg>
          </button>
          <CopyButton text={() => raw} label={t("copyCode")} />
        </span>
      </div>
      <pre ref={preRef} className="md-pre" tabIndex={collapsed ? -1 : 0}>{children}</pre>
      {long && (
        <div className="md-code-foot" data-collapsed={collapsed || undefined}>
          <button type="button" className="md-more" onClick={toggle} aria-expanded={expanded}>
            {expanded ? t("showLess") : t("showAllLines", { count: lines })}
            <Svg className="md-i md-more-chev"><path d="M7 10l5 5 5-5" /></Svg>
          </button>
        </div>
      )}
    </div>
  );
}

function MathBlock({ tex, children }: { tex: string; children: ReactNode }) {
  const t = useT("app.markdown");
  return (
    <div className="md-math">
      <div className="md-math-scroll">{children}</div>
      <CopyButton text={() => tex} label={t("copyLatex")} className="md-math-copy" />
    </div>
  );
}

// ---------------------------------------------------------------- files + images

function StoredFile({ id, name, compact }: { id: string; name: string; compact: boolean }) {
  const t = useT("app.markdown");
  const { info: meta, missing } = useFileMetaState(id);
  // Deleted from the Files page: a calm "File deleted" card, never a spinner or a broken open.
  if (missing) return <FileCard name={name || t("file")} compact={compact} note={t("fileDeleted")} className="md-file-error" />;
  return <FileCard id={id} name={meta?.name || name || t("file")} mime={meta?.mime} size={meta?.size} kind={meta?.kind} compact={compact} />;
}

function MediaFile({ path, name, compact }: { path: string; name: string; compact: boolean }) {
  const t = useT("app.files.preview");
  const { info, error, pending } = useResolvedFile(path);
  if (!info) {
    return error && !pending
      ? <FileCard name={name} compact={compact} className="md-file-error" />
      : <span className={cx(compact ? "files-chip" : "files-card", "is-loading")} aria-busy="true"><span className="files-thumb files-thumb-shimmer" /><span className="files-card-text"><span className="files-card-name">{name}</span>{pending && <span className="files-card-meta">{t("writing")}</span>}</span></span>;
  }
  return <FileCard id={info.id} name={info.name || name} mime={info.mime} size={info.size} kind={info.kind} compact={compact} />;
}

function MdImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const t = useT("app.markdown");
  const { openImage, document: doc } = useContext(MdCtx);
  const fileId = hermesFileId(src);
  const [allowExternal, setAllowExternal] = useState(false); // the reader tapped "Load image": a remote image is never fetched on its own
  const id = doc ? null : fileId;
  const remote = useFileUrl(id ?? "");
  const meta = useFileMeta(id);
  const found = id ? "own" : classifyImageSrc(src, typeof location === "undefined" ? undefined : location.host);
  // In a previewed document only inline data: images load; anything that would be fetched stays a placeholder.
  const kind = doc && (fileId || found === "own") ? "blocked" : found;
  const url = id ? remote.url : kind === "own" || kind === "data" || (allowExternal && kind === "external") ? src || null : null;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const w = meta?.width, h = meta?.height;
  const style: React.CSSProperties | undefined = w && h ? { aspectRatio: `${w} / ${h}`, width: `min(100%, ${w}px, ${Math.round((420 * w) / h)}px)` } : undefined;
  if (!id && (kind === "external" || kind === "blocked") && !(allowExternal && kind === "external")) {
    // An image from somewhere else: never fetched by itself (the URL itself can carry stolen data). The user may open it.
    const href = kind === "external" ? safeExternalHref(src) : null;
    let host = "";
    try { host = href ? new URL(href).hostname : ""; } catch { /* none */ }
    return (
      <span className="md-img md-img-external" role="group" aria-label={t("externalAria", { host: host || t("anotherSite") })}>
        <span>{host ? t("notLoadedFrom", { alt: alt || t("image"), host }) : t("notLoaded", { alt: alt || t("image") })}</span>
        {href && <button type="button" className="md-link-btn" onClick={() => setAllowExternal(true)}>{t("rich.loadImage")}</button>}
        {href && <a href={href} target="_blank" rel="noopener noreferrer nofollow">{t("openImage")}</a>}
      </span>
    );
  }
  if (failed || remote.error) {
    if (remote.status === 404) return <FileCard name={alt || t("image")} note={t("fileDeleted")} className="md-file-error" />;
    return <span className="md-img md-img-broken" title={remote.error ?? t("loadFailedTitle")}>{t("loadFailed", { alt: alt || t("image") })}</span>;
  }
  return (
    <button type="button" className="md-img" data-loaded={loaded || undefined} data-sized={style ? true : undefined} style={style}
      aria-label={alt ? t("openImageAlt", { alt }) : t("openImage")} title={title}
      onClick={(e) => { const img = e.currentTarget.querySelector("img"); if (img && loaded) openImage(img); }}>
      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="md-img-el" src={url} alt={alt ?? ""} referrerPolicy="no-referrer" data-file-id={id ?? undefined} loading="lazy" decoding="async" draggable={false}
          onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      )}
    </button>
  );
}

// ---------------------------------------------------------------- components

type P<T extends keyof React.JSX.IntrinsicElements> = React.JSX.IntrinsicElements[T] & { node?: unknown; [k: `data-${string}`]: unknown };

const FILE_HREF = /^(hermes-file:|hermes-media:|hermes-download:|hermes-title:)/;
function isFileLink(n: HNode): boolean {
  return n.type === "element" && (n as { tagName: string }).tagName === "a" && FILE_HREF.test(String((n as { properties: { href?: unknown } }).properties?.href ?? ""));
}

function Anchor({ node, href, children, ...rest }: P<"a">) {
  const t = useT("app.markdown");
  const { prefix, fnNumber, document: doc } = useContext(MdCtx);
  const { footnotes, fileRow } = useContext(BlockCtx);
  const label = node ? textOf(node as HNode) : "";
  // A previewed document: file, media and study links are inert text (no resolve, no copy into Files, no live card).
  if (doc && href && (FILE_HREF.test(href) || /^tavix-[a-z]+:/.test(href))) return <span>{children}</span>;
  const fileId = hermesFileId(href);
  const cited = pageOfLink(href);
  if (fileId && cited && !fileRow) return <PageCite id={fileId} page={cited} label={label} />;
  if (fileId) return <StoredFile id={fileId} name={label} compact={!fileRow} />;
  // Media finder (docs/MEDIA.md): a running download's live card, a copyrighted title's where-to-watch card.
  const job = hermesDownloadId(href);
  if (job) return <DownloadCard id={job} name={label || t("file")} />;
  const titleCard = hermesTitleId(href);
  if (titleCard) return <TitleCardView id={titleCard} name={label || t("file")} />;
  const media = mediaPathOf(href);
  if (media) return <MediaFile path={media} name={label || media.split("/").pop() || t("file")} compact={!fileRow} />;

  // tavix-* inside a sentence: a styled in-app link to the object (its live card follows the block); unknown kinds
  // stay plain text.
  if (href && /^tavix-[a-z]+:/.test(href)) {
    const edu = parseEduLink(href);
    if (!edu) return <span data-testid="edu-link-unknown">{children}</span>;
    return <ChatLink href={eduHref(href)!} className="md-link md-edu-link" data-testid="edu-link" data-edu-kind={edu.kind}>{children}</ChatLink>;
  }
  if (rest["data-footnote-ref"] !== undefined) {
    if (footnotes) return null;
    const id = (href ?? "").slice(1);
    const slug = id.startsWith(`${prefix}fn-`) ? id.slice(prefix.length + 3) : id;
    const n = fnNumber(decodeURIComponent(slug)) ?? children;
    return (
      <a {...rest} href={href} className="md-fnref" onClick={(e) => { e.preventDefault(); scrollToId(id); }}>{n}</a>
    );
  }
  if (rest["data-footnote-backref"] !== undefined) {
    const id = (href ?? "").slice(1);
    return (
      <a {...rest} href={href} className="md-fnback" onClick={(e) => { e.preventDefault(); scrollToId(id); }}>
        <Svg className="md-i" sw={1.8}><path d="M9 14l-4-4 4-4" /><path d="M5 10h9a5 5 0 0 1 0 10h-2" /></Svg>
      </a>
    );
  }
  if (!href) return <span>{children}</span>;
  if (href.startsWith("#")) {
    return <a {...rest} href={href} className="md-link" onClick={(e) => { e.preventDefault(); scrollToId(href.slice(1)); }}>{children}</a>;
  }
  const external = isExternalHref(href);
  return (
    <a {...rest} href={href} className="md-link" target="_blank" rel="noopener noreferrer nofollow" title={external ? href : undefined}>
      {children}
      {external && <>{"⁠"}<Svg className="md-ext" sw={1.9}><path d="M8 16L16 8M9.5 8H16v6.5" /></Svg></>}
    </a>
  );
}

function Para({ node, children, ...rest }: P<"p">) {
  const block = useContext(BlockCtx);
  const { document: doc } = useContext(MdCtx);
  const kids = ((node as { children?: HNode[] } | undefined)?.children ?? []);
  const onlyFiles = kids.some(isFileLink) && kids.every((k) => isFileLink(k) || (k.type === "text" && !String((k as { value: string }).value).trim()) || (k.type === "element" && (k as { tagName: string }).tagName === "br"));
  if (onlyFiles && !doc) {
    return (
      <BlockCtx.Provider value={{ ...block, fileRow: true }}>
        <div className="md-files">{children}</div>
      </BlockCtx.Provider>
    );
  }
  // Each paragraph takes its direction from its own words: English prose on an Arabic page (and the reverse) reads right.
  return <p dir="auto" {...rest}>{children}</p>;
}

function Callout({ kind, fold, title, children }: { kind: CalloutKind; fold?: "open" | "closed"; title?: string; children: ReactNode }) {
  const t = useT("app.markdown");
  const label = title || t(`callout.${kind}`);
  const head = <>{CALLOUT[kind].icon}<span>{label}</span></>;
  if (fold) {
    // A collapsible callout is a native <details>: keyboard, find-in-page and screen readers work without extra code.
    return (
      <details className="md-callout md-fold" data-kind={kind} open={fold === "open" || undefined} aria-label={label}>
        <summary className="md-callout-title">{head}<Svg className="md-i md-fold-chev"><path d="M7 10l5 5 5-5" /></Svg></summary>
        <div className="md-callout-body">{children}</div>
      </details>
    );
  }
  return (
    <div className="md-callout" data-kind={kind} role="note" aria-label={label}>
      <div className="md-callout-title">{head}</div>
      <div className="md-callout-body">{children}</div>
    </div>
  );
}

/** A cell's visible text. KaTeX renders every formula twice (MathML for screen readers + the visible HTML) and the MathML also
 *  carries the TeX source: reading textContent as is gave "xxx" for x and the raw LaTeX in the mobile card labels. */
export const cellText = (c: Element) => {
  let n: Element = c;
  if (c.querySelector(".katex-mathml")) { n = c.cloneNode(true) as Element; n.querySelectorAll(".katex-mathml").forEach((m) => m.remove()); }
  return (n.textContent ?? "").replace(/\s+/g, " ").trim();
};
const NUMERIC = /^[-+−]?[$€£¥]?\s?[-+−]?\d[\d,. \u202f\u00a0]*(?:[eE][-+]?\d+)?\s?(?:%|[a-zA-Zµ°/$€£]{0,4})$/;
/** Rows of a rendered table as text (header first). */
function tableRows(root: HTMLElement): string[][] {
  return Array.from(root.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map(cellText));
}
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** Number-looking cells compare as numbers (12.5%, $1,200, 3 kg), the rest as text in the reader's language. */
function sortKey(v: string): number | string {
  if (NUMERIC.test(v)) { const n = parseFloat(v.replace(/[^\d.eE+\-−]/g, "").replace("−", "-")); if (Number.isFinite(n)) return n; }
  return v;
}

function TableWrap({ children }: { children: ReactNode }) {
  const t = useT("app.markdown");
  const { tail } = useContext(BlockCtx);
  const box = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);

  // Number columns line up on the right (tabular figures) and headers become sort buttons once the table is complete.
  useLayoutEffect(() => {
    const root = box.current;
    const table = root?.querySelector("table");
    if (!root || !table) return;
    const body = Array.from(table.tBodies[0]?.rows ?? []);
    const heads = Array.from(table.tHead?.rows[0]?.cells ?? []);
    // 3+ columns become one card per row when the column is narrow (CSS container query): every cell names its column.
    root.toggleAttribute("data-many", heads.length >= 3);
    body.forEach((r) => Array.from(r.cells).forEach((c, i) => { const h = heads[i]; if (h) c.setAttribute("data-label", cellText(h)); }));
    heads.forEach((th, i) => {
      const num = body.length > 0 && body.every((r) => { const v = r.cells[i] ? cellText(r.cells[i]!) : ""; return v === "" || NUMERIC.test(v); }) && body.some((r) => r.cells[i] && cellText(r.cells[i]!) !== "");
      th.toggleAttribute("data-num", num);
      body.forEach((r) => r.cells[i]?.toggleAttribute("data-num", num));
      // Only number columns sort: sorting a text comparison table ("PostgreSQL" vs "MongoDB" rows) just scrambles it.
      if (tail || body.length < 2 || !num) { th.removeAttribute("tabindex"); th.removeAttribute("role"); th.removeAttribute("data-sortable"); th.removeAttribute("aria-sort"); th.removeAttribute("title"); return; }
      th.setAttribute("tabindex", "0"); th.setAttribute("role", "columnheader"); th.setAttribute("data-sortable", "");
      th.setAttribute("aria-sort", sort?.col === i ? (sort.dir === 1 ? "ascending" : "descending") : "none");
      th.title = t("rich.sortBy", { column: cellText(th) });
    });
  }, [children, tail, sort, t]);

  // Sorting reorders the rows in place (the original order is kept on the rows so "unsorted" restores it).
  useLayoutEffect(() => {
    const tb = box.current?.querySelector("table")?.tBodies[0];
    if (!tb) return;
    const rows = Array.from(tb.rows);
    rows.forEach((r, i) => { if (!r.dataset.o) r.dataset.o = String(i); });
    const col = sort?.col, dir = sort?.dir ?? 1;
    const cmp = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    rows.sort((a, b) => {
      if (col === undefined) return Number(a.dataset.o) - Number(b.dataset.o);
      const x = sortKey(a.cells[col] ? cellText(a.cells[col]!) : ""), y = sortKey(b.cells[col] ? cellText(b.cells[col]!) : "");
      const d = typeof x === "number" && typeof y === "number" ? x - y : cmp.compare(String(x), String(y));
      return (d || Number(a.dataset.o) - Number(b.dataset.o)) * dir;
    });
    rows.forEach((r) => tb.appendChild(r));
  }, [sort]);

  const pick = (e: { target: EventTarget | null }) => {
    const th = (e.target as HTMLElement | null)?.closest("th[data-sortable]") as HTMLTableCellElement | null;
    if (!th) return false;
    const col = th.cellIndex;
    setSort((s) => (s?.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null));
    return true;
  };
  const text = (sep: "\t" | ",") => (box.current ? tableRows(box.current) : []).map((r) => r.map((c) => (sep === "," ? csvCell(c) : c)).join(sep)).join("\n");
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff", text(",")], { type: "text/csv;charset=utf-8" }));
    a.download = "table.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  };
  return (
    <div className="md-tablebox">
      <div ref={box} className="md-table" tabIndex={0} role="region" aria-label={t("table")} data-sorted={sort ? "" : undefined}
        onClick={(e) => { pick(e); }} onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).matches?.("th[data-sortable]")) { e.preventDefault(); pick(e); } }}>
        {children}
      </div>
      {!tail && (
        <span className="md-table-tools">
          <CopyButton text={() => text("\t")} label={t("rich.copyTable")} />
          <button type="button" className="md-btn" onClick={download} title={t("rich.downloadCsv")} aria-label={t("rich.downloadCsv")}>
            <Svg className="md-i"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></Svg>
          </button>
        </span>
      )}
      <span className="sr-only" role="status" aria-live="polite">{sort ? t(sort.dir === 1 ? "rich.sortedAsc" : "rich.sortedDesc", { column: box.current?.querySelector("table")?.tHead?.rows[0]?.cells[sort.col]?.textContent ?? "" }) : ""}</span>
    </div>
  );
}


function MermaidFence({ source }: { source: string }) {
  const { open } = useContext(BlockCtx);
  return <Suspense fallback={<MermaidFallback source={source} />}><MermaidBlock source={source} streaming={open} /></Suspense>;
}
// Until the diagram code loads: an empty card as high as the skeleton will be (no jump when it arrives).
const MermaidFallback = ({ source }: { source: string }) => <div className="card my-3 overflow-hidden" aria-busy="true"><div style={{ height: 53 + guessDiagramHeight(source) }} /></div>;

const components: Components = {
  a: Anchor as Components["a"],
  p: Para as Components["p"],
  // An image title is its caption: shown under the picture (and no longer a hover tooltip).
  img: ({ node: _n, src, alt, title }) => title
    ? <span className="md-figure"><MdImage src={typeof src === "string" ? src : undefined} alt={alt} /><span className="md-caption" dir="auto">{title}</span></span>
    : <MdImage src={typeof src === "string" ? src : undefined} alt={alt} />,
  pre: ({ node: _n, children, ...rest }) => {
    const r = rest as Record<string, unknown>;
    if (String(r["data-lang"] ?? "") === "mermaid") return <MermaidFence source={String(r["data-raw"] ?? "")} />;
    return <CodeBlock raw={String(r["data-raw"] ?? "")} lang={String(r["data-lang"] ?? "")} lines={Number(r["data-lines"] ?? 0)} title={r["data-title"] as string | undefined} diff={r["data-diff"] === true || r["data-diff"] === "true" || undefined}>{children}</CodeBlock>;
  },
  div: ({ node: _n, className, children, ...rest }) => {
    if (className?.split(" ").includes("md-math")) return <MathBlock tex={String((rest as Record<string, unknown>)["data-tex"] ?? "")}>{children}</MathBlock>;
    return <div className={className} {...rest}>{children}</div>;
  },
  h1: ({ node: _n, ...rest }) => <h1 dir="auto" {...rest} />,
  h2: ({ node: _n, ...rest }) => <h2 dir="auto" {...rest} />,
  h3: ({ node: _n, ...rest }) => <h3 dir="auto" {...rest} />,
  h4: ({ node: _n, ...rest }) => <h4 dir="auto" {...rest} />,
  ul: ({ node: _n, ...rest }) => <ul dir="auto" {...rest} />,
  ol: ({ node: _n, ...rest }) => <ol dir="auto" {...rest} />,
  blockquote: ({ node: _n, children, ...rest }) => {
    const kind = (rest as Record<string, unknown>)["data-callout"] as CalloutKind | undefined;
    if (!kind || !CALLOUT[kind]) return <blockquote dir="auto">{children}</blockquote>;
    const r = rest as Record<string, unknown>;
    return <Callout kind={kind} fold={r["data-fold"] as "open" | "closed" | undefined} title={r["data-title"] as string | undefined}>{children}</Callout>;
  },
  table: ({ node: _n, children, ...rest }) => (
    <TableWrap><table {...rest}>{children}</table></TableWrap>
  ),
  // A task item's text names its checkbox (QA-146): the li hands its text down, the box reads it.
  li: ({ node, children, ...rest }) => {
    const task = typeof rest.className === "string" && rest.className.includes("task-list-item");
    return task ? <TaskLabel.Provider value={textOf(node as unknown as HNode).trim()}><li {...rest}>{children}</li></TaskLabel.Provider> : <li {...rest}>{children}</li>;
  },
  input: function TaskCheck({ node: _n, type, checked }) {
    const label = useContext(TaskLabel);
    if (type !== "checkbox") return null;
    return (
      <span className="md-check" role="checkbox" aria-label={label || undefined} aria-checked={!!checked} aria-disabled="true" data-checked={checked || undefined}>
        <Svg className="md-i" sw={2.4}><path d="M6 12.5l4 4 8-9" /></Svg>
      </span>
    );
  },
  section: function Section({ node: _n, children, ...rest }) {
    const { footnotes } = useContext(BlockCtx);
    if ((rest as Record<string, unknown>)["data-footnotes"] !== undefined && !footnotes) return null;
    return <section {...rest} className="md-footnotes">{children}</section>;
  },
};

// ---------------------------------------------------------------- blocks

const REMARK = [remarkGfm, remarkMath, remarkDeflist, remarkBreaks];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Plugins = any[];
/** rehype plugins for one block; KaTeX and highlight.js join once loaded (markdown/heavy.ts). Cached per combination. */
const pluginCache = new Map<string, Plugins>();
function pluginsFor(heavy: HeavyPlugins | null, animate: boolean, tail: boolean): Plugins {
  const key = `${heavy ? 1 : 0}${animate ? 1 : 0}${tail ? 1 : 0}`;
  let p = pluginCache.get(key);
  if (!p) {
    p = [rehypeMathWrap, ...(heavy ? [heavy.katex, rehypeMathPunct, heavy.highlight] : []), rehypeCodeLines, rehypeCallouts, ...(animate ? [rehypeWords] : []), ...(tail ? [rehypeCaret] : [])];
    pluginCache.set(key, p);
  }
  return p;
}

/** `$$x$$` alone on a line is display math (remark-math only treats fenced `$$` lines as a block). */
export function displayMath(md: string): string {
  return md.includes("$$") ? md.replace(/^([ \t]*)\$\$([^\n$]+?)\$\$[ \t]*$/gm, (_m, ind: string, body: string) => `${ind}$$\n${ind}${body.trim()}\n${ind}$$`) : md;
}

/**
 * Models write math as \(…\) / \[…\] as often as $$…$$: rewrite those to $$ (outside code) so one syntax renders,
 * and wrap a bare mhchem `\ce{…}` / `\pu{…}` in prose as inline math.
 */
export function normalizeMath(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : wrapBareChem(part
      .replace(/\\\[([\s\S]+?)\\\]/g, (_m, m: string) => `\n$$\n${m.trim()}\n$$\n`)
      .replace(/\\\(([^\n]+?)\\\)/g, (_m, m: string) => `$$${m.trim()}$$`))))
    .join("");
}

const Block = memo(function Block({ text, prefix, animate, tail, footnotes, open = false }: { text: string; prefix: string; animate: boolean; tail: boolean; footnotes?: boolean; open?: boolean }) {
  const ctx = useMemo(() => ({ tail, footnotes: !!footnotes, fileRow: false, open }), [tail, footnotes, open]);
  const md = useMemo(() => displayMath(normalizeMath(text)), [text]);
  const heavy = useHeavy(needsHeavy(md));
  const plugins = pluginsFor(heavy, animate, tail);
  return (
    <BlockCtx.Provider value={ctx}>
      <div className={cx("md-block", animate && "md-anim", footnotes && "md-fnblock")}>
        <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={plugins} remarkRehypeOptions={{ clobberPrefix: prefix }} urlTransform={safeUrl} components={components}>
          {md}
        </ReactMarkdown>
      </div>
    </BlockCtx.Provider>
  );
});

const MarkdownBody = memo(function MarkdownBody({ text, streaming = false, className, document = false, citeFile = null, slotId = null }: {
  text: string; streaming?: boolean; className?: string; document?: boolean; citeFile?: string | null; slotId?: string | null;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const prefix = `md${useId().replace(/[^a-zA-Z0-9]/g, "")}-`;
  const norm = useMemo(() => normalizeMarkdown(citeFile ? linkPageCites(text ?? "", citeFile) : (text ?? ""), { media: !document }), [text, document, citeFile]);
  const blocks = useMemo(() => splitBlocks(norm), [norm]);
  const defs = useMemo(() => collectDefinitions(norm), [norm]);
  const fnKey = defs.footnotes.join("\u0000");

  // Blocks from this index on arrived while streaming (they fade in, word by word). History renders still.
  const firstLive = useRef<number>(streaming ? Math.max(0, blocks.length - 1) : Number.POSITIVE_INFINITY);
  if (streaming && firstLive.current === Number.POSITIVE_INFINITY) firstLive.current = Math.max(0, blocks.length - 1);

  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const openImage = useCallback((img: HTMLImageElement) => {
    const all = Array.from(rootRef.current?.querySelectorAll<HTMLImageElement>("img.md-img-el") ?? []).filter((i) => i.complete && i.naturalWidth);
    const images = all.map((i) => ({ src: i.currentSrc || i.src, name: i.alt || undefined, id: i.dataset.fileId || undefined }));
    setViewer({ images, index: Math.max(0, all.indexOf(img)) });
  }, []);
  const ctx = useMemo<MdCtxValue>(() => {
    const order = fnKey ? fnKey.split("\u0000").map(footnoteSlug) : [];
    return { prefix, openImage, document, fnNumber: (slug) => { const i = order.indexOf(slug.toLowerCase()); return i < 0 ? null : i + 1; } };
  }, [prefix, openImage, fnKey, document]);

  const last = blocks.length - 1;
  const slotAt = slotId ? blocks.findIndex((b) => b.includes(slotId)) : -1;
  return (
    <MdCtx.Provider value={ctx}>
      <div ref={rootRef} className={cx("tvx-md", className)} data-streaming={streaming || undefined}>
        {blocks.map((b, i) => {
          const tail = streaming && i === last;
          const closed = tail ? autoClose(b) : b;
          const block = <Block text={withDefinitions(closed, defs.defs)} prefix={prefix} animate={i >= firstLive.current} tail={tail} open={closed !== b} />;
          return <Fragment key={i}>{block}{slotId && i === slotAt && <PaperSlot id={slotId} />}</Fragment>;
        })}
        {streaming && blocks.length === 0 && <span className="md-caret md-caret-solo" aria-hidden />}
        {defs.footnotes.length > 0 && (
          <Block
            key="fn" prefix={prefix} animate={false} tail={false} footnotes
            text={`${defs.footnotes.map((l) => `[^${l}]`).join(" ")}\n\n${defs.footnoteDefs}`}
          />
        )}
      </div>
      {viewer && <ImageViewer images={viewer.images} index={viewer.index} onClose={() => setViewer(null)} />}
    </MdCtx.Provider>
  );
});

/**
 * Markdown. `blocks` (chat replies, transcripts): ```graph fences become interactive graphs (a skeleton while the
 * fence is still streaming) and tavix-* links become live study cards after the block that mentions them (a line that
 * is only the link becomes the card), both outside the prose styles.
 * `cards={false}` (print) shows the link label instead of a live card. `document` (file previews) renders a file's
 * own Markdown inertly: no `MEDIA:` lines, file cards, study links or fetched images, so opening it has no effects.
 */
export const Markdown = memo(function Markdown({ text, className, streaming = false, blocks = false, cards = true, document = false, reply }: {
  text: string; className?: string; streaming?: boolean; blocks?: boolean; cards?: boolean; document?: boolean;
  /** The whole assistant answer this text is a part of: bare "(p. 8)" cites link to its one PDF, and a PDF card shows its paper header. */
  reply?: string;
}) {
  const source = text ?? "";
  const citeFile = useMemo(() => (reply && !document ? singlePdfId(reply) : null), [reply, document]);
  const mentions = useMemo(() => (reply && !document ? mentionedFigures(reply) : []), [reply, document]);
  const replyCtx = useMemo(() => (reply && !document && cards ? { mentions } : null), [reply, document, cards, mentions]);
  if (document) return <MarkdownBody text={source} className={className} document />;
  // The PDF is named in a sentence (a chip, no card of its own here): its paper header follows the text.
  const slotId = replyCtx && citeFile && source.includes(citeFile) && !cardIdsOf(source).has(citeFile) ? citeFile : null;
  if (!blocks || (!source.includes("```") && !source.includes("tavix-"))) return <ReplyCtx.Provider value={replyCtx}><MarkdownBody text={source} streaming={streaming} className={className} citeFile={citeFile} slotId={slotId} /></ReplyCtx.Provider>;
  const parts = splitReply(source, { streaming });
  return (
    <ReplyCtx.Provider value={replyCtx}>
    <div className="min-w-0" data-testid="reply-parts">
      {parts.map((p, i) => p.type === "md" ? <MarkdownBody key={i} text={p.text} streaming={streaming && i === parts.length - 1} className={className} citeFile={citeFile} slotId={slotId} />
        : p.type === "graph" ? <Suspense key={i} fallback={<Skeleton className="h-48 w-full rounded-[12px]" />}><GraphBlock lang={p.lang} body={p.body} complete={p.complete} parsed={p.parsed} /></Suspense>
        : cards ? <EduLinkCard key={`${p.kind}:${p.id}:${i}`} kind={p.kind} id={p.id} label={p.label} />
        : <MarkdownBody key={i} text={`**${p.label}**`} className={className} />)}
    </div>
    </ReplyCtx.Provider>
  );
});
