// Files in chat, pure logic (docs/FILES.md §5): user-bubble chips, reply preprocessing, composer attachment state.
// No React Native imports: unit tested under node (logic.test.ts).
import { FILE_ID_RE } from "@hermes/protocol";
import { fileKindOf, formatBytes, parseAttachments, THUMB_KINDS as PROTOCOL_THUMB_KINDS, type ContentMismatch, type FileInfo, type FileKind } from "@hermes/client";

/** A file shown as a chip (user attachments) or referenced by an assistant reply. */
export interface FileRef {
  id: string; name: string; kind: FileKind;
  size?: number; mime?: string;
  /** From the `<attachments>` block, e.g. "PDF, 1 page, 2.3 MB". */
  summary?: string;
  /** Local file:// URI of this device's own upload (instant thumbnail in the sent bubble). */
  localUri?: string;
}

function partText(p: unknown): string {
  if (typeof p === "string") return p;
  if (p && typeof p === "object") {
    const o = p as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (typeof o.content === "string") return o.content;
  }
  return "";
}

/**
 * A stored user message → the user's own text + attachment chips. The sidecar puts the `<attachments>` block (and the
 * per-file digests) in its own text part, so each text part is parsed on its own; `image_url` parts are not shown.
 */
export function userContent(content: unknown): { text: string; files: FileRef[] } {
  const parts = Array.isArray(content) ? content : [content];
  const texts: string[] = [];
  const files: FileRef[] = [];
  for (const p of parts) {
    if (p && typeof p === "object" && "type" in p && (p as { type: unknown }).type !== "text" && !("text" in p)) continue;
    const parsed = parseAttachments(partText(p));
    if (parsed.text) texts.push(parsed.text);
    for (const f of parsed.files) {
      if (!files.some((x) => x.id === f.id)) files.push({ id: f.id, name: f.name, kind: fileKindOf(f.name), summary: f.summary || undefined });
    }
  }
  return { text: texts.join("\n").trim(), files };
}

/**
 * While a reply streams, hides a trailing half-written link or image (`[name`, `[name](hermes-file:f_ab`, `![alt`…)
 * so a file card never flashes as raw markdown or a broken image; it appears once the closing `)` arrives.
 */
export function hideIncompleteLink(text: string): string {
  const m = /!?\[[^\]\n]{0,200}(?:\](?:\([^)\s]{0,300})?)?$/.exec(text);
  return m ? text.slice(0, m.index) : text;
}

export const MEDIA_SCHEME = "hermes-media:";
/**
 * Upstream `MEDIA:/abs/path` lines → `[name](hermes-media:<encoded path>)` links the markdown renders as file cards
 * (after files/resolve). While streaming, the last (possibly half-written) line is left alone.
 */
export function mediaToLinks(text: string, streaming = false): string {
  if (!text.includes("MEDIA:")) return text;
  const lines = text.split("\n");
  return lines.map((line, i) => {
    if (streaming && i === lines.length - 1) return line;
    const m = /^[ \t]*MEDIA:[ \t]*(\/[^\n]*?)[ \t]*$/.exec(line);
    if (!m) return line;
    const path = m[1]!;
    const name = (path.split("/").pop() || "file").replace(/[[\]\\]/g, "");
    return `\n[${name}](${MEDIA_SCHEME}${encodeURIComponent(path).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)})\n`;
  }).join("\n");
}

/** The absolute path in a `hermes-media:` link, or null. */
export function mediaPathOf(href: string | null | undefined): string | null {
  if (!href?.startsWith(MEDIA_SCHEME)) return null;
  try {
    const p = decodeURIComponent(href.slice(MEDIA_SCHEME.length));
    return p.startsWith("/") ? p : null;
  } catch { return null; }
}

/** The markdown source to render for a reply (streaming: no half-written links). */
export function replySource(text: string, streaming: boolean): string {
  return mediaToLinks(streaming ? hideIncompleteLink(text) : text, streaming);
}

/** Inline raster `data:image/*` URLs are rendered; anything else (svg, scripts) is not. */
export const isSafeDataImage = (url: string) => /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(url);

/** Picked files are capped like the instance (HERMES_FILES_MAX_BYTES default). */
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
/** Programs and installers are not attachable (nothing in chat can use them, and they are a common way to spread malware). */
const BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|dll|apk|ipa|app|dmg|pkg|jar|vbs|ps1|sh)$/i;

/** Why a picked file cannot be attached, in plain words; null when it can. */
export function attachProblem(f: { name: string; size: number }): string | null {
  if (BLOCKED_EXT.test(f.name)) return "Programs and installers can't be attached.";
  if (f.size <= 0) return "This file is empty.";
  if (f.size > MAX_UPLOAD_BYTES) return `Files can be up to ${formatBytes(MAX_UPLOAD_BYTES)}. This one is ${formatBytes(f.size)}.`;
  return null;
}

export type AttachmentStatus = "uploading" | "done" | "error";
export interface Attachment {
  key: string;
  uri: string;
  name: string; size: number; mime: string; kind: FileKind;
  status: AttachmentStatus;
  sent: number;
  error?: string;
  /** Set once uploaded (or when an unsent message is edited): what is sent with the message. */
  info?: FileInfo & { local?: string };
  /** Web only: the picked File (there is no file:// path to read slices from). */
  blob?: Blob;
  /** The first bytes don't match the name (advisory: the file still uploads and sends). */
  warning?: ContentMismatch;
}

/** Send is enabled once every upload finished: a failed one must be retried or removed first. Files-only is fine. */
export function canSend(text: string, items: Pick<Attachment, "status">[], streaming: boolean): boolean {
  if (streaming || items.some((a) => a.status !== "done")) return false;
  return text.trim().length > 0 || items.some((a) => a.status === "done");
}

/** 0..99 while uploading (100 only once the server has the file), 100 when done. */
export function uploadPct(a: Pick<Attachment, "sent" | "size" | "status">): number {
  if (a.status === "done") return 100;
  return a.size > 0 ? Math.min(99, Math.floor((a.sent / a.size) * 100)) : 0;
}

/** Every byte is sent and the server is finishing the upload (shown as "Finishing…"). */
export function finishing(a: Pick<Attachment, "sent" | "size" | "status">): boolean {
  return a.status === "uploading" && a.size > 0 && a.sent >= a.size;
}

const MISMATCH_WHAT: Record<ContentMismatch["actual"], string> = {
  text: "contains plain text", image: "contains an image", pdf: "contains a PDF", zip: "looks like a zip archive or an Office document",
  ole: "looks like an older Office file or a password-protected document", media: "looks like a video, audio or HEIC photo",
  binary: "its contents look like a different format",
};
/** A content warning in words (same as the web chip's English): a short line and the full sentence. */
export function mismatchText(w: ContentMismatch): { short: string; text: string } {
  const ext = w.ext.toUpperCase();
  return {
    short: `Doesn’t look like a ${ext}`,
    text: `This file is named .${w.ext} but ${MISMATCH_WHAT[w.actual]}. Vixi may not be able to read it as a ${ext}.`,
  };
}

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/heif": "heif", "image/gif": "gif", "image/webp": "webp",
  "video/mp4": "mp4", "video/quicktime": "mov", "application/pdf": "pdf",
};

/** A display name for a picked asset (camera shots and some library picks have no file name). */
export function pickedName(p: { fileName?: string | null; name?: string | null; uri: string; mimeType?: string | null }, now = Date.now()): string {
  const given = (p.fileName ?? p.name ?? "").trim();
  if (given) return given;
  const fromUri = decodeURIComponent(p.uri.split(/[?#]/)[0]!.split("/").pop() ?? "");
  if (/\.[a-z0-9]{2,5}$/i.test(fromUri) && !/^[0-9A-F-]{36}\./i.test(fromUri)) return fromUri;
  const ext = (p.mimeType && MIME_EXT[p.mimeType.toLowerCase()]) || (/\.([a-z0-9]{2,5})$/i.exec(fromUri)?.[1] ?? "jpg").toLowerCase();
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.mimeType?.startsWith("video/") ? "video" : "photo"}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
}

/** A file name that is safe as the last segment of a cache path. */
export function cacheName(name: string): string {
  return (name.replace(/[/\\\0:]/g, "_").replace(/^\.+/, "").trim() || "file").slice(0, 120);
}

/** Thumbnails exist for these kinds (docs/FILES.md §5, `THUMB_KINDS` in @hermes/protocol); others show an icon without asking. */
export const THUMB_KINDS: ReadonlySet<FileKind> = new Set(PROTOCOL_THUMB_KINDS);

// ---------------------------------------------------------------- public links (docs/FILES.md §6)

/** English for now, like the rest of the app's file UI; one place so the i18n pass picks them up together. */
export const LINK_STRINGS = {
  sendFile: "Send file…",
  copyLink: "Copy public link",
  stopLink: "Stop sharing link",
  cancel: "Cancel",
  copied: (date: string) => `Link copied · expires ${date}`,
  copiedBody: "Anyone with the link can download the file, no Vixi account needed.",
  stopConfirm: "Stop sharing? The link stops working right away.",
  stopped: "Link stopped",
  expired: "Link expired",
  failed: "Couldn't make a link. Try again in a moment.",
  tooMany: "This file already has 10 active links. Stop sharing one first.",
  expires: (date: string) => `Expires ${date}`,
  copy: "Copy",
  copiedShort: "Copied",
  stop: "Stop sharing",
};

/** "Nov 5, 2026" in the device's locale (falls back to the ISO date). */
export function linkDate(iso: string, locale?: string): string {
  try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso)); } catch { return iso.slice(0, 10); }
}

/** The public link in a share_file tool result (`{link: {id, url, expiresAt}}`), or null. */
export function publicLinkOf(json: unknown): { id: string; url: string; expiresAt: string; fileId?: string } | null {
  const l = json && typeof json === "object" ? (json as { link?: unknown }).link : null;
  if (!l || typeof l !== "object") return null;
  const { id, url, expiresAt } = l as Record<string, unknown>;
  const fid = (json as { id?: unknown }).id;
  return typeof id === "string" && typeof url === "string" && /^https:\/\//.test(url) && typeof expiresAt === "string"
    ? { id, url, expiresAt, ...(typeof fid === "string" && FILE_ID_RE.test(fid) ? { fileId: fid } : {}) } : null;
}
