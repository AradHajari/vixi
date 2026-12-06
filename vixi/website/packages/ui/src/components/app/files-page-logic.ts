// Pure helpers for the Files page and the file preview (no React, no DOM): search, filters, date sections, which
// preview body a file gets, and where an undone delete goes back. files-page-logic.test.ts covers them.
import { fileKindOf, fileMatchesQuery, fileQueryTerms, type FileInfo, type FileKind } from "@hermes/client";

/** Same rule as the instance's `?q=` (hermes_cloud/files.py `matches_query`): every term in the name or the kind's words. */
export function matchesQuery(name: string, kind: FileKind | string, q: string): boolean {
  return fileMatchesQuery(name, kind, q);
}
export { fileQueryTerms as queryTerms };

export type Direction = "all" | "in" | "out";
export type TypeFilter = "all" | "image" | "pdf" | "document" | "spreadsheet" | "presentation" | "media" | "other" | "docs";
export const TYPE_FILTERS: readonly TypeFilter[] = ["all", "image", "pdf", "document", "spreadsheet", "presentation", "media", "other"];

const NAMED: readonly FileKind[] = ["image", "pdf", "document", "spreadsheet", "presentation", "audio", "video"];
const ALL_KINDS: readonly FileKind[] = ["image", "pdf", "document", "spreadsheet", "presentation", "audio", "video", "archive", "model3d", "text", "code", "data", "font", "other"];

/** The kinds a type filter covers (sent to the server as `kind=`); `undefined` = no filter. */
export function kindsOf(type: TypeFilter): FileKind[] | undefined {
  if (type === "all") return undefined;
  if (type === "media") return ["audio", "video"];
  if (type === "docs") return ["pdf", "document", "spreadsheet", "presentation", "text"];
  if (type === "other") return ALL_KINDS.filter((k) => !NAMED.includes(k));
  return [type];
}

export const kindOfFile = (f: Pick<FileInfo, "name" | "mime"> & { kind?: FileKind }): FileKind => f.kind ?? fileKindOf(f.name, f.mime);

/** Newest first; `id` breaks ties (same second), like the instance. */
export function compareFiles(a: Pick<FileInfo, "createdAt" | "id">, b: Pick<FileInfo, "createdAt" | "id">): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function filterFiles<F extends FileInfo>(files: readonly F[], opts: { dir?: Direction; type?: TypeFilter; q?: string }): F[] {
  const kinds = kindsOf(opts.type ?? "all");
  const terms = fileQueryTerms(opts.q);
  return files.filter((f) => (!opts.dir || opts.dir === "all" || f.direction === opts.dir)
    && (!kinds || kinds.includes(kindOfFile(f)))
    && (!terms.length || fileMatchesQuery(f.name, kindOfFile(f), terms)));
}

/** The Files page's one row of filter chips: each is a direction or a group of kinds. */
export type QuickFilter = "all" | "images" | "documents" | "vixi" | "uploaded";
export const QUICK_FILTERS: readonly QuickFilter[] = ["all", "images", "documents", "vixi", "uploaded"];
export function quickFilter(v: QuickFilter): { dir: Direction; type: TypeFilter } {
  if (v === "images") return { dir: "all", type: "image" };
  if (v === "documents") return { dir: "all", type: "docs" };
  if (v === "vixi") return { dir: "out", type: "all" };
  if (v === "uploaded") return { dir: "in", type: "all" };
  return { dir: "all", type: "all" };
}

export type FileSort = "newest" | "oldest" | "name" | "size";
export const FILE_SORTS: readonly FileSort[] = ["newest", "oldest", "name", "size"];
/** Orders what is loaded (input is newest first). Name is natural order ("file 2" before "file 10"); size is largest first. */
export function sortFiles<F extends FileInfo>(files: readonly F[], sort: FileSort, locale?: string): F[] {
  if (sort === "newest") return [...files];
  if (sort === "oldest") return [...files].reverse();
  if (sort === "size") return [...files].sort((a, b) => b.size - a.size || compareFiles(a, b));
  const c = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return [...files].sort((a, b) => c.compare(a.name, b.name) || compareFiles(a, b));
}

/** Merges a page of files into what is loaded (deduped by id, sorted). */
export function mergeFiles<F extends FileInfo>(have: readonly F[], more: readonly F[]): F[] {
  const byId = new Map<string, F>();
  for (const f of have) byId.set(f.id, f);
  for (const f of more) byId.set(f.id, f);
  return [...byId.values()].sort(compareFiles);
}

/** What the instance is asked for a filter (direction, kinds, search); `key` names the view for its paging cursor. */
export type ServerFilter = { key: string; direction?: "in" | "out"; kinds?: FileKind[]; q?: string };
export function serverFilter(dir: Direction, type: TypeFilter, q: string): ServerFilter {
  const terms = fileQueryTerms(q);
  const f: ServerFilter = { key: "" };
  if (dir !== "all") f.direction = dir;
  const kinds = kindsOf(type);
  if (kinds) f.kinds = kinds;
  if (terms.length) f.q = q.trim().slice(0, 200);
  f.key = JSON.stringify([f.direction ?? "", f.kinds?.join(",") ?? "", terms.join(" ")]);
  return f;
}

/**
 * Applies a view's first page to what is loaded: within the page's window (everything when there is nothing older,
 * else items at least as new as its oldest) the page is the truth for files the view covers, so ones deleted
 * elsewhere drop out; loaded items outside the view or older than the window stay.
 */
export function applyFirstPage<F extends FileInfo>(have: readonly F[], page: { files: readonly F[]; more: boolean }, inView: (f: F) => boolean): F[] {
  const oldest = page.files[page.files.length - 1];
  const inWindow = (f: F) => !page.more || !oldest || compareFiles(f, oldest) <= 0;
  return mergeFiles(have.filter((f) => !(inView(f) && inWindow(f))), page.files);
}

/** Puts a restored file back at its sorted position (no duplicate if it is already there). */
export function undoReinsert<F extends FileInfo>(files: readonly F[], file: F): F[] {
  return mergeFiles(files.filter((f) => f.id !== file.id), [file]);
}

// ---------------------------------------------------------------- date sections

export type Section<F> = { key: string; kind: "today" | "yesterday" | "week" | "month"; label?: string; items: F[] };

/** "YYYY-MM-DD" of `d` in `timeZone` (default: the device's). */
function dayKey(d: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
const dayNumber = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / 86_400_000;

/** Today / Yesterday / Previous 7 days, then one section per month ("October 2026"), newest first. */
export function groupByDate<F extends Pick<FileInfo, "createdAt">>(files: readonly F[], opts: { now?: Date; locale?: string; timeZone?: string } = {}): Section<F>[] {
  const now = opts.now ?? new Date();
  const today = dayNumber(dayKey(now, opts.timeZone));
  const monthFmt = new Intl.DateTimeFormat(opts.locale, { month: "long", year: "numeric", timeZone: opts.timeZone });
  const out: Section<F>[] = [];
  for (const f of files) {
    const d = new Date(f.createdAt);
    if (Number.isNaN(d.getTime())) continue;
    const key = dayKey(d, opts.timeZone);
    const ago = today - dayNumber(key);
    const s: Omit<Section<F>, "items"> = ago <= 0 ? { key: "today", kind: "today" }
      : ago === 1 ? { key: "yesterday", kind: "yesterday" }
      : ago < 7 ? { key: "week", kind: "week" }
      : { key: key.slice(0, 7), kind: "month", label: monthFmt.format(d) };
    const last = out[out.length - 1];
    if (last?.key === s.key) last.items.push(f);
    else out.push({ ...s, items: [f] });
  }
  return out;
}

// ---------------------------------------------------------------- preview routing

export type PreviewBody = "image" | "pdf" | "text" | "markdown" | "audio" | "video" | "epub" | "html" | "archive" | "fallback";
/** Biggest document the app renders itself (PDF.js gets the whole file); bigger ones offer Download. */
export const MAX_PREVIEW_BYTES = 100 * 1024 * 1024;
/** Text previews show at most this much. */
export const MAX_TEXT_BYTES = 1024 * 1024;
/** Office formats the instance converts to PDF (mirrors OFFICE_EXT in hermes_cloud/files.py). */
const OFFICE_EXT = new Set("docx doc odt rtf pages xlsx xlsm xls ods numbers pptx ppt odp key".split(" "));
const TEXT_EXT = new Set("csv tsv txt log md markdown rst tex json jsonl ndjson xml yaml yml toml ini geojson ics vcf".split(" "));

const extOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();

/** Which body the preview overlay shows for a file. CSV/TSV are text (the instance doesn't convert them). */
export function previewBody(kind: FileKind | string, name: string, size?: number | null): PreviewBody {
  const ext = extOf(name);
  if (ext === "md" || ext === "markdown") return (size ?? 0) > MAX_TEXT_BYTES * 4 ? "fallback" : "markdown";
  if (ext === "html" || ext === "htm") return (size ?? 0) > MAX_TEXT_BYTES ? "fallback" : "html";
  if (ext === "zip") return "archive";
  if (ext === "epub") return (size ?? 0) > MAX_PREVIEW_BYTES ? "fallback" : "epub";
  if (kind === "image") return "image";
  if (kind === "audio") return "audio";
  if (kind === "video") return "video";
  if (TEXT_EXT.has(ext) || kind === "text" || kind === "code" || kind === "data") return "text";
  if (kind === "pdf" || ((kind === "document" || kind === "spreadsheet" || kind === "presentation") && OFFICE_EXT.has(ext))) {
    return (size ?? 0) > MAX_PREVIEW_BYTES ? "fallback" : "pdf";
  }
  return "fallback";
}

/** A file too big to preview in the app (Download still works): said plainly instead of "no preview". */
export function tooBig(kind: FileKind | string, name: string, size?: number | null): boolean {
  const ext = extOf(name);
  const limit = ext === "md" || ext === "markdown" ? MAX_TEXT_BYTES * 4 : ext === "html" || ext === "htm" ? MAX_TEXT_BYTES : MAX_PREVIEW_BYTES;
  return (size ?? 0) > limit && previewBody(kind, name, size) === "fallback" && previewBody(kind, name, 0) !== "fallback";
}

/** Pretty-printed JSON (2 spaces) when `text` parses and is not huge; otherwise the text unchanged. JSON Lines stay as they are. */
export function prettyJson(text: string): string {
  if (text.length > 512 * 1024) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

/** HTTP status of an API error (0 when unknown). */
export const statusOf = (e: unknown): number => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) || 0 : 0);
/** Error code of an API error ("" when unknown). */
export const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code ?? "") : "");

/** Identity of a preview item: the stored id, else its URL, else its name. */
export const previewKey = (it: { id?: string; src?: string; name?: string } | undefined): string => (it ? it.id ?? it.src ?? it.name ?? "" : "");

/**
 * Where the open item is now: the list may have refreshed since it was opened. -1 when it is gone. A list that holds the
 * same key twice (the same image shown twice in a chat) resolves to the occurrence nearest `hint`.
 */
export function locatePreview(items: readonly { id?: string; src?: string; name?: string }[], key: string, hint = 0): number {
  if (previewKey(items[hint]) === key && key !== "") return hint;
  let best = -1;
  items.forEach((it, i) => {
    if (previewKey(it) === key && (best < 0 || Math.abs(i - hint) < Math.abs(best - hint))) best = i;
  });
  return best;
}

/** How long a transient failure (toolkit crash, 5xx, offline) waits before the same file is requested again. */
export const RETRY_AFTER_MS = 15_000;

/** Whether a cached blob/thumbnail entry should be requested (again): never loaded, or failed transiently and the back-off is over. */
export function shouldLoad(e: { error: string | null; promise: unknown; final: boolean; retryAt: number } | undefined, now: number): boolean {
  return !e || (!!e.error && !e.promise && !e.final && now >= e.retryAt);
}
