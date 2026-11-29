// Files in chat (docs/FILES.md): uploads (single-shot / chunked + resume), downloads, and the pure helpers every
// client uses to render attachments and agent outputs. Works with browser fetch and React Native / expo fetch.
import {
  FILE_ID_RE, FILE_SINGLE_SHOT_MAX, FILES_EDGE_PATH, HERMES_FILE_SCHEME, PREVIEW_KINDS, THUMB_KINDS, type FileInfo, type FileKind,
} from "@hermes/protocol";
import type { HermesClient } from "./index";

export { FILE_ID_RE, FILE_SINGLE_SHOT_MAX, FILES_EDGE_PATH, HERMES_FILE_SCHEME, PREVIEW_KINDS, THUMB_KINDS };

/** Extra detail for `onProgress`: the byte range `[start, end)` being sent right now (chunked uploads). */
export interface UploadProgressInfo { inFlight?: [number, number] }

export interface UploadSource {
  name: string;
  size: number;
  mime?: string;
  /** A Blob/File (web), bytes, or a reader for `[start, end)` (mobile: read the file in slices). */
  data: Blob | Uint8Array | ((start: number, end: number) => Promise<Uint8Array>);
}
export interface UploadOptions {
  sessionId?: string;
  /** `sent` = bytes the server acknowledged; `info.inFlight` = the chunk on the wire (lets UIs animate between acks). */
  onProgress?: (sent: number, total: number, info?: UploadProgressInfo) => void;
  signal?: AbortSignal;
  /** Retries per request on network errors / 5xx (default 3). */
  retries?: number;
  /** Base backoff between retries, doubled each time (default 500 ms). */
  retryDelayMs?: number;
  /**
   * Called once, before any upload request, with what the first bytes say about the name (`contentMismatch`): null
   * when they match, cannot be judged or could not be read. Advisory only: the upload is never blocked or renamed.
   */
  onContentCheck?: (mismatch: ContentMismatch | null) => void;
}

const enc = encodeURIComponent;

function abortError(): Error {
  const e = new Error("The upload was cancelled.");
  e.name = "AbortError";
  return e;
}
const isAbort = (e: unknown, signal?: AbortSignal) => !!signal?.aborted || (e instanceof Error && e.name === "AbortError");
/** Network failure (fetch rejects with TypeError) or a 5xx: worth retrying. */
function retryable(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  // 507 insufficient_storage / 501 won't get better by retrying.
  if (typeof status === "number") return status >= 500 && status !== 501 && status !== 507;
  return e instanceof TypeError || (e instanceof Error && /network|fetch|socket|ECONN/i.test(e.message));
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => { signal?.removeEventListener("abort", on); resolve(); }, ms);
    const on = () => { clearTimeout(t); reject(abortError()); };
    signal?.addEventListener("abort", on, { once: true });
  });
}

/** Bytes for `[start, end)` as a fetch body. Uint8Array goes as an exact ArrayBuffer slice (React Native fetch). */
async function bodyOf(data: UploadSource["data"], start: number, end: number): Promise<Blob | ArrayBuffer> {
  if (typeof data === "function") return toArrayBuffer(await data(start, end));
  if (data instanceof Uint8Array) return toArrayBuffer(data.subarray(start, end));
  return (data as Blob).slice(start, end);
}
function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

async function withRetry<T>(fn: () => Promise<T>, opts: UploadOptions, onRetry?: () => void): Promise<T> {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw abortError();
    try {
      return await fn();
    } catch (e) {
      if (isAbort(e, opts.signal)) throw abortError();
      if (attempt >= retries || !retryable(e)) throw e;
      onRetry?.();
      await wait((opts.retryDelayMs ?? 500) * 2 ** attempt, opts.signal);
    }
  }
}

/** `received` from a 409 offset mismatch (`{received}` or `{error:{received}}`), or null. */
function receivedOf(e: unknown): number | null {
  const x = e as { status?: number; body?: { received?: unknown; error?: { received?: unknown } } } | null;
  if (x?.status !== 409) return null;
  const r = x.body?.received ?? x.body?.error?.received;
  return typeof r === "number" && r >= 0 ? r : null;
}

/** MIME types browsers and pickers often leave blank (HEIC from an iPhone, Markdown): inferred from the extension. */
const MIME_BY_EXT: Record<string, string> = {
  heic: "image/heic", heif: "image/heif", avif: "image/avif", md: "text/markdown", csv: "text/csv", json: "application/json",
};
export function inferMime(name: string, mime?: string | null): string {
  return mime || MIME_BY_EXT[(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()] || "";
}

/**
 * Uploads one file (docs/FILES.md §2): one request up to `UPLOAD_SINGLE_SHOT`, else chunked with resume. Chunks start
 * small and adapt to the measured throughput (`nextChunkSize`) so progress moves every second or two on a slow link.
 */
export async function uploadFile(client: HermesClient, src: UploadSource, opts: UploadOptions = {}): Promise<FileInfo> {
  const mime = inferMime(src.name, src.mime || (typeof Blob !== "undefined" && src.data instanceof Blob ? src.data.type : ""));
  const total = src.size;
  const signal = opts.signal;
  if (signal?.aborted) throw abortError();
  if (total === 0) {
    // The instance refuses 0-byte files too (400 empty_file); refuse here without a request.
    // Shaped like HermesApiError (status/code/body) without importing it (index.ts imports this module).
    const message = `\u201c${src.name}\u201d is empty (0 bytes), so there's nothing to send.`;
    throw Object.assign(new Error(message), { name: "HermesApiError", status: 400, code: "empty_file", body: { error: { code: "empty_file", message } } });
  }
  if (opts.onContentCheck) {
    // Before any request, so a single-reader source (mobile file handle) is never read twice at once.
    const head = await readHead(src);
    if (signal?.aborted) throw abortError();
    opts.onContentCheck(head ? contentMismatch(src.name, head) : null);
  }
  let shown = 0;
  /** `inFlight` is the byte range about to go on the wire (omitted once everything is sent). */
  const progress = (sent: number, inFlight?: [number, number]) => {
    shown = Math.max(shown, Math.min(sent, total));
    opts.onProgress?.(shown, total, inFlight ? { inFlight } : undefined);
  };
  progress(0, [0, total <= UPLOAD_SINGLE_SHOT ? total : Math.min(UPLOAD_FIRST_CHUNK, total)]);
  const octet = { "content-type": "application/octet-stream" };

  if (total <= UPLOAD_SINGLE_SHOT) {
    const q = new URLSearchParams({ name: src.name });
    if (mime) q.set("mime", mime);
    if (opts.sessionId) q.set("sessionId", opts.sessionId);
    const info = await withRetry(async () => {
      const body = await bodyOf(src.data, 0, total);
      const res = await client.raw("edge", `${FILES_EDGE_PATH}?${q}`, { method: "POST", body, headers: octet, signal });
      return (await res.json()) as FileInfo;
    }, opts);
    progress(total);
    return info;
  }

  const start = await withRetry(() => client.request<{ uploadId: string; chunkSize?: number; maxSize?: number }>("edge", `${FILES_EDGE_PATH}/uploads`, {
    method: "POST", signal,
    json: { name: src.name, size: total, ...(mime ? { mime } : {}), ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) },
  }), opts);
  const uploadId = start.uploadId;
  // The server's per-PUT ceiling; chunks adapt below it.
  const maxChunk = Math.max(1, Math.min(start.chunkSize || FILE_SINGLE_SHOT_MAX, FILE_SINGLE_SHOT_MAX));
  const base = `${FILES_EDGE_PATH}/uploads/${enc(uploadId)}`;
  const cancel = () => { void client.raw("edge", base, { method: "DELETE" }).catch(() => undefined); };
  try {
    let offset = 0;
    let resumes = 0;
    let chunk = Math.min(UPLOAD_FIRST_CHUNK, maxChunk);
    while (offset < total) {
      const end = Math.min(offset + chunk, total);
      const at = offset;
      let retried = false;
      const t0 = Date.now();
      try {
        const r = await withRetry(async () => {
          const body = await bodyOf(src.data, at, end);
          const res = await client.raw("edge", `${base}?offset=${at}`, { method: "PUT", body, headers: octet, signal });
          return (await res.json()) as { received: number };
        }, opts, () => { retried = true; });
        offset = typeof r.received === "number" ? r.received : end;
        chunk = retried ? halveChunk(chunk, maxChunk) : nextChunkSize(chunk, end - at, Date.now() - t0, maxChunk);
      } catch (e) {
        const received = receivedOf(e);
        // The server has a different offset (a retried chunk landed, or another attempt): continue from there.
        if (received === null || ++resumes > 20) throw e;
        offset = received;
        chunk = halveChunk(chunk, maxChunk);
      }
      progress(offset, offset < total ? [offset, Math.min(offset + chunk, total)] : undefined);
    }
    return await withRetry(() => client.request<FileInfo>("edge", `${base}/complete`, { method: "POST", json: {}, signal }), opts);
  } catch (e) {
    if (isAbort(e, signal)) { cancel(); throw abortError(); }
    cancel();
    throw e;
  }
}

// ---------------------------------------------------------------- adaptive chunks

/** Files up to this size go in one request (bigger ones are chunked so progress can move). */
export const UPLOAD_SINGLE_SHOT = 1024 * 1024;
/** The first chunk of a chunked upload; later ones follow the measured throughput. */
export const UPLOAD_FIRST_CHUNK = 256 * 1024;
/** Chunk sizes are multiples of this (the tunnel relays 64 KiB frames). */
export const UPLOAD_CHUNK_STEP = 64 * 1024;
/** Each chunk aims to take about this long. */
const CHUNK_TARGET_MS = 1500;
const CHUNK_GROWTH = 4;

const floorStep = (n: number) => Math.floor(n / UPLOAD_CHUNK_STEP) * UPLOAD_CHUNK_STEP;
const clampChunk = (n: number, max: number) => Math.min(max, Math.max(Math.min(UPLOAD_FIRST_CHUNK, max), floorStep(n)));
const halveChunk = (prev: number, max: number) => clampChunk(prev / 2, max);

/**
 * The next chunk size after `bytes` took `ms`: about 1.5 s of that throughput, at most ×4 the previous chunk, a
 * multiple of 64 KiB between 256 KiB and `max` (or `max` itself when the server's chunk size is below 256 KiB).
 */
export function nextChunkSize(prev: number, bytes: number, ms: number, max: number): number {
  const grown = Math.max(prev, UPLOAD_FIRST_CHUNK) * CHUNK_GROWTH;
  const target = ms > 0 && bytes > 0 ? (bytes / ms) * CHUNK_TARGET_MS : grown;
  return clampChunk(Math.min(target, grown), max);
}

// ---------------------------------------------------------------- content check

/** How many leading bytes `uploadFile` reads for `onContentCheck`. */
export const CONTENT_HEAD_BYTES = 4096;

/** What the first bytes of a file look like. "unknown": no bytes to judge. */
export type ContentType = "pdf" | "image" | "zip" | "ole" | "media" | "text" | "binary" | "unknown";
/** A file whose name promises one format while its bytes are another (`ext` lower case, without the dot). */
export interface ContentMismatch { ext: string; expected: "pdf" | "image" | "zip"; actual: Exclude<ContentType, "unknown"> }

const hasBytes = (h: Uint8Array, i: number, ...bytes: number[]) => bytes.every((b, k) => h[i + k] === b);
const ascii = (h: Uint8Array, i: number, s: string) => hasBytes(h, i, ...Array.from(s, (c) => c.charCodeAt(0)));

/** An MP3/AAC frame header (11 sync bits); FF FE / FF FF are a UTF-16 BOM or padding, not audio. */
const isMpegFrame = (h: Uint8Array) => h[0] === 0xff && h.length > 1 && (h[1]! & 0xe0) === 0xe0 && h[1]! < 0xfe;

/** Valid UTF-8 (a sequence cut off by the end of `head` counts), no NUL and few control bytes. */
function looksLikeText(h: Uint8Array): boolean {
  if (hasBytes(h, 0, 0xff, 0xfe) || hasBytes(h, 0, 0xfe, 0xff)) return true; // UTF-16 BOM
  let ctrl = 0;
  for (let i = 0; i < h.length; i++) {
    const b = h[i]!;
    if (b === 0) return false;
    if (b < 0x80) { if (b < 0x20 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 27) ctrl++; continue; }
    const n = b > 0xf4 ? -1 : b >= 0xf0 ? 3 : b >= 0xe0 ? 2 : b >= 0xc2 ? 1 : -1;
    if (n < 0) return false;
    for (let k = 1; k <= n; k++) {
      if (i + k >= h.length) return true; // cut mid-character at the end of the head
      if ((h[i + k]! & 0xc0) !== 0x80) return false;
    }
    i += n;
  }
  return ctrl <= Math.max(2, h.length / 100);
}

/** The format the first bytes of a file show (magic numbers; text when it decodes as UTF-8). */
export function sniffContent(head: Uint8Array): ContentType {
  const h = head;
  if (!h.length) return "unknown";
  const pdf = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  for (let i = 0, n = Math.min(h.length - pdf.length, 1024); i <= n; i++) if (hasBytes(h, i, ...pdf)) return "pdf";
  if (hasBytes(h, 0, 0x89, 0x50, 0x4e, 0x47) || hasBytes(h, 0, 0xff, 0xd8, 0xff) || ascii(h, 0, "GIF8") || (ascii(h, 0, "RIFF") && ascii(h, 8, "WEBP"))
    || (ascii(h, 0, "BM") && h.length >= 14 && hasBytes(h, 6, 0, 0, 0, 0)) || hasBytes(h, 0, 0x49, 0x49, 0x2a, 0) || hasBytes(h, 0, 0x4d, 0x4d, 0, 0x2a)) return "image";
  if (ascii(h, 4, "ftyp")) return ascii(h, 8, "avif") || ascii(h, 8, "avis") ? "image" : "media"; // MP4/MOV/M4A/HEIC
  if (hasBytes(h, 0, 0x50, 0x4b, 0x03, 0x04) || hasBytes(h, 0, 0x50, 0x4b, 0x05, 0x06)) return "zip";
  if (hasBytes(h, 0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return "ole";
  if (ascii(h, 0, "ID3") || ascii(h, 0, "OggS") || ascii(h, 0, "fLaC") || hasBytes(h, 0, 0x1a, 0x45, 0xdf, 0xa3)
    || (ascii(h, 0, "RIFF") && (ascii(h, 8, "WAVE") || ascii(h, 8, "AVI "))) || isMpegFrame(h)) return "media";
  return looksLikeText(h) ? "text" : "binary";
}

const EXPECTED_BY_EXT: Record<string, ContentMismatch["expected"]> = {
  pdf: "pdf", png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", docx: "zip", xlsx: "zip", pptx: "zip",
};

/**
 * A mismatch between the name and the first bytes, or null. Only `.pdf`, raster images (any raster format passes:
 * the instance renames those) and docx/xlsx/pptx (must be zip) are judged, so other files never get a false warning.
 */
export function contentMismatch(name: string, head: Uint8Array): ContentMismatch | null {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
  const expected = EXPECTED_BY_EXT[ext];
  if (!expected) return null;
  const actual = sniffContent(head);
  return actual === "unknown" || actual === expected ? null : { ext, expected, actual };
}

/** The first `CONTENT_HEAD_BYTES` of a source, or null when they cannot be read. */
async function readHead(src: UploadSource): Promise<Uint8Array | null> {
  const n = Math.min(src.size, CONTENT_HEAD_BYTES);
  try {
    if (typeof src.data === "function") return await src.data(0, n);
    if (src.data instanceof Uint8Array) return src.data.subarray(0, n);
    return new Uint8Array(await (src.data as Blob).slice(0, n).arrayBuffer());
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- pure helpers

export interface AttachmentRef { id: string; name: string; summary: string; path: string }

const BLOCK_RE = /<attachments>[ \t]*\r?\n((?:[ \t]*-[^\n]*\r?\n)*)[ \t]*<\/attachments>/;
/**
 * Upstream Hermes saves each image input as a hint line in the stored user turn (agent/image_routing.py):
 * `[Image attached at: /abs/path]` for a native image, `[Image attached: https://…]` for a remote URL. The image shows
 * as a chip from the attachments block. Only a whole line with an absolute path or http(s) URL: the phrase typed
 * mid-sentence stays.
 */
export const NATIVE_IMAGE_RE = /^[ \t]*\[Image attached(?: at)?: (?:\/|https?:\/\/)[^\n]*?\][ \t]*(?:\r?\n|$)/gm;

/**
 * Splits a stored user message into the user's own text and the sidecar's `<attachments>` block (docs/FILES.md §3).
 * The block and the per-file digests that follow it live in one text part after the user's text, so everything from
 * `<attachments>` to the end of `text` is removed, and so are upstream's `[Image attached…]` lines. Pass one text
 * part at a time when you have the parts.
 */
export function parseAttachments(raw: string): { text: string; files: AttachmentRef[] } {
  // Each marker line, with the blank lines around it, becomes one paragraph break (none at the start). Only whole
  // blank lines go: the next line keeps its indentation (an indented code block stays one), and the user's own
  // spacing elsewhere stays as typed.
  const marked = raw.replace(NATIVE_IMAGE_RE, "\u0000");
  const text = marked === raw ? raw : marked.replace(/\s*\u0000(?:[ \t]*\r?\n|\u0000)*/g, "\n\n").replace(/^\n\n/, "");
  const m = BLOCK_RE.exec(text);
  if (!m) return { text: text === raw ? raw : text.replace(/\s+$/, ""), files: [] };
  const files: AttachmentRef[] = [];
  for (const line of m[1]!.split(/\r?\n/)) {
    const l = line.trim().replace(/^-\s*/, "");
    if (!l) continue;
    const parts = l.split(" | ");
    const last = parts[parts.length - 1]!.trim();
    if (!last.startsWith(HERMES_FILE_SCHEME)) continue;
    const id = last.slice(HERMES_FILE_SCHEME.length);
    if (!FILE_ID_RE.test(id)) continue;
    const path = parts.length >= 3 ? parts[parts.length - 2]!.trim() : "";
    const summary = parts.length >= 4 ? parts[parts.length - 3]!.trim() : "";
    const name = (parts.length >= 4 ? parts.slice(0, -3) : parts.slice(0, 1)).join(" | ").trim() || path.split("/").pop() || id;
    if (!files.some((f) => f.id === id)) files.push({ id, name, summary, path });
  }
  return { text: text.slice(0, m.index).replace(/\s+$/, ""), files };
}

/** File ids referenced as `hermes-file:<id>` (links, images or bare), unique, in order. */
export function hermesFileIds(markdown: string): string[] {
  const out: string[] = [];
  for (const m of markdown.matchAll(/hermes-file:(f_[a-z2-7]{20})(?![a-z2-7])/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** The id in a `hermes-file:<id>` URL, or null. */
export function hermesFileId(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(HERMES_FILE_SCHEME)) return null;
  const id = url.slice(HERMES_FILE_SCHEME.length).split(/[?#]/)[0]!;
  return FILE_ID_RE.test(id) ? id : null;
}

/** Upstream Hermes media tags: a line `MEDIA:/abs/path`. Global + multiline; group 1 is the path. */
export const MEDIA_RE = /^[ \t]*MEDIA:[ \t]*(\/[^\n]*?)[ \t]*$/gm;
/** Absolute paths from `MEDIA:/path` lines, unique, in order. */
export function mediaPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MEDIA_RE)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

const EXT: Array<[FileKind, string[]]> = [
  ["image", ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "svg", "ico"]],
  ["pdf", ["pdf"]],
  ["document", ["doc", "docx", "odt", "rtf", "pages", "epub", "dotx", "eml", "msg"]],
  ["spreadsheet", ["xls", "xlsx", "xlsm", "ods", "numbers", "tsv", "csv"]],
  ["presentation", ["ppt", "pptx", "odp", "key", "potx"]],
  ["audio", ["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "weba", "aiff"]],
  ["video", ["mp4", "mov", "webm", "mkv", "avi", "m4v", "ogv"]],
  ["archive", ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst"]],
  ["model3d", ["stl", "obj", "glb", "gltf", "ply", "off", "3mf", "step", "stp", "fbx", "usdz"]],
  ["text", ["txt", "md", "markdown", "rst", "log", "tex"]],
  ["code", ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "html", "htm", "css", "scss", "lua", "r", "scala", "dart", "vue", "svelte"]],
  ["data", ["json", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "ini", "parquet", "sqlite", "db", "geojson"]],
  ["font", ["ttf", "otf", "woff", "woff2"]],
];

/** Kind from the file name's extension, then the MIME type (same buckets as the instance). */
export function fileKindOf(name: string, mime?: string | null): FileKind {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
  for (const [kind, exts] of EXT) if (ext && exts.includes(ext)) return kind;
  const m = (mime ?? "").toLowerCase().split(";")[0]!.trim();
  if (!m) return "other";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("font/")) return "font";
  if (m.startsWith("model/")) return "model3d";
  if (/spreadsheet|excel|csv/.test(m)) return "spreadsheet";
  if (/presentation|powerpoint/.test(m)) return "presentation";
  if (/wordprocessing|msword|opendocument\.text|rtf|epub/.test(m)) return "document";
  if (/zip|tar|gzip|x-7z|rar|compressed/.test(m)) return "archive";
  if (/json|xml|yaml/.test(m)) return "data";
  if (m.startsWith("text/")) return "text";
  return "other";
}

const KIND_LABELS: Record<FileKind, string> = {
  image: "Image", pdf: "PDF", document: "Document", spreadsheet: "Spreadsheet", presentation: "Presentation", audio: "Audio",
  video: "Video", archive: "Archive", model3d: "3D model", text: "Text", code: "Code", data: "Data", font: "Font", other: "File",
};
export function fileKindLabel(kind: FileKind | string | null | undefined): string {
  return KIND_LABELS[(kind ?? "other") as FileKind] ?? "File";
}

/** Extra words a search term may match per kind; mirrors KIND_WORDS + KIND_LABEL in hermes_cloud/files.py. */
const KIND_WORDS: Record<FileKind, string> = {
  image: "image photo picture", pdf: "pdf", document: "document doc", spreadsheet: "spreadsheet sheet table",
  presentation: "presentation slides deck", audio: "audio sound music", video: "video movie", archive: "archive zip",
  model3d: "3d model", text: "text", code: "code", data: "data", font: "font", other: "file",
};
/** Search cap shared with the instance (`MAX_QUERY`). */
export const FILE_QUERY_MAX = 200;

/** Accent- and case-blind form for file search ("Résumé" → "resume"); mirrors `fold` in hermes_cloud/files.py. */
export function foldForSearch(text: string): string {
  return text.normalize("NFKD").replace(/\p{Mn}/gu, "").normalize("NFC").toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ");
}

/** Search terms of `q` (capped at 200 chars); empty = no filter. */
export function fileQueryTerms(q: string | null | undefined): string[] {
  return foldForSearch(String(q ?? "").slice(0, FILE_QUERY_MAX)).split(/\s+/).filter(Boolean);
}

/** True when every term of `q` is in the file's name or its kind's words (same rule as the instance's `?q=`). */
export function fileMatchesQuery(name: string, kind: FileKind | string, q: string | string[]): boolean {
  const terms = Array.isArray(q) ? q : fileQueryTerms(q);
  if (!terms.length) return true;
  const hay = foldForSearch(name);
  const words = foldForSearch(`${KIND_WORDS[kind as FileKind] ?? ""} ${KIND_LABELS[kind as FileKind] ?? ""}`);
  return terms.every((t) => hay.includes(t) || words.includes(t));
}

/** 1536 → "1.5 KB" (binary units, one decimal under 10). */
export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)} ${units[i]}`;
}
