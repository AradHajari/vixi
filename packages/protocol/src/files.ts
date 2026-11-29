// Files in chat (input + output). Contract: docs/FILES.md.

export type FileKind = "image" | "pdf" | "document" | "spreadsheet" | "presentation" | "audio" | "video" | "archive"
  | "model3d" | "text" | "code" | "data" | "font" | "other";

export interface FileInfo {
  id: string; name: string; mime: string; size: number; kind: FileKind;
  /** in: uploaded, out: made by Vixi, shot: a computer-use screenshot (kept with its chat step, not in Files lists). */
  direction: "in" | "out" | "shot";
  /** absolute path the agent sees, e.g. /opt/data/files/f_x/report.pdf */
  path: string;
  /** ISO */
  createdAt: string;
  sessionId?: string | null;
  sha256?: string;
  hasThumb: boolean;
  /** A PDF rendering is ready at `<id>/preview` (always true for PDFs; Office files once converted). */
  hasPreview?: boolean;
  /** Byte size of the PDF at /preview once it exists (the file itself for PDFs): lets a viewer range-read it without a probe. */
  previewSize?: number;
  width?: number; height?: number; pages?: number; durationS?: number;
}

/** Markdown link scheme for stored files: `[name](hermes-file:<id>)`, `![name](hermes-file:<id>)`. */
export const HERMES_FILE_SCHEME = "hermes-file:";
/** `f_` + 20 chars of lowercase base32. Anything else is a 404. */
export const FILE_ID_RE = /^f_[a-z2-7]{20}$/;
/** Files up to this size go up in one request; bigger ones use the chunked upload (8 MiB chunks). */
export const FILE_SINGLE_SHOT_MAX = 8 * 1024 * 1024;
/** Edge path of the files API (docs/FILES.md §2). */
export const FILES_EDGE_PATH = "/u/hermes-cloud/files";
/**
 * Widths (px) of the cached WebP renditions at `/img?w=`: 32 is the blur-up placeholder (~300 B), the rest are the
 * responsive ladder. Any other `w` is rounded up to the next entry (capped at the last); the file itself stays at `/`.
 */
export const FILE_IMAGE_WIDTHS: readonly number[] = [32, 256, 512, 1024, 2048];
/** Kinds the instance can make a `<id>/thumb` for (first page, frame or render). */
export const THUMB_KINDS: readonly FileKind[] = ["image", "pdf", "document", "spreadsheet", "presentation", "video", "model3d", "font"];
/** Kinds that may have a PDF rendering at `<id>/preview` (PDFs, and Office formats the instance converts). */
export const PREVIEW_KINDS: readonly FileKind[] = ["pdf", "document", "spreadsheet", "presentation"];

/** Options for listing files (docs/FILES.md §2). `before`/`beforeId` is the last item of the previous page. */
export interface ListFilesOptions {
  sessionId?: string;
  direction?: "in" | "out";
  /** Every space-separated term must be in the name or the kind's words (case- and accent-blind). */
  q?: string;
  kinds?: FileKind[];
  before?: string;
  beforeId?: string;
  limit?: number;
  signal?: AbortSignal;
}

// ---- Public links (docs/FILES.md §6): a file anyone with the URL can download, no Vixi account needed.

/** A public link as its owner sees it (Files panel, chat tool card, agent). */
export interface FileLink {
  /** uuid */
  id: string;
  /** `f_…` */
  fileId: string;
  /** `https://<web>/s/<token>`; the token is recomputed by control, never stored. */
  url: string;
  /** ISO */
  createdAt: string;
  /** ISO */
  expiresAt: string;
  revokedAt?: string | null;
  /** Downloads received in full (the edge counts a GET from byte 0 once its response finished; HEAD probes,
   *  thumbnails, resumed ranges and cancelled or failed downloads are not counted). */
  opens: number;
  lastOpenedAt?: string | null;
  createdBy: "user" | "agent";
  name: string; size: number; mime: string; kind: FileKind;
}
/** Expiry choices offered everywhere; there is no "never". */
export const FILE_LINK_EXPIRY_DAYS = [1, 7, 30] as const;
export type FileLinkExpiryDays = (typeof FILE_LINK_EXPIRY_DAYS)[number];
export const FILE_LINK_DEFAULT_DAYS = 7;
/** Active links per file / per account. */
export const FILE_LINK_MAX_PER_FILE = 10;
export const FILE_LINK_MAX_PER_USER = 200;
/** 32 random-looking bytes, base64url (43 chars). */
export const FILE_LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/**
 * Whether a link remembered from a stored tool result still works. Control's active list (not revoked, not expired) is the
 * truth; `active` is null when it could not be fetched, and then only the expiry date can tell.
 */
export function fileLinkState(link: { id: string; expiresAt: string }, active: readonly { id: string }[] | null, now: number = Date.now()): "live" | "expired" | "stopped" {
  const exp = Date.parse(link.expiresAt);
  if (Number.isFinite(exp) && exp <= now) return "expired";
  if (active && !active.some((l) => l.id === link.id)) return "stopped";
  return "live";
}
/** Types the public page may show inline (never active content: html, svg, xml, js). */
export const FILE_LINK_PREVIEWABLE_RE = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/[a-z0-9.+-]+|application\/pdf)$/;
export const fileLinkPreviewable = (mime: string) => FILE_LINK_PREVIEWABLE_RE.test((mime || "").split(";")[0]!.trim().toLowerCase());
/** Public, unauthenticated: what the /s/<token> page may show (no owner identity, no path). */
export interface PublicFileLink {
  name: string; size: number; mime: string; kind: FileKind; hasThumb: boolean;
  /** ISO */
  expiresAt: string;
  previewable: boolean;
  /** `<edge>/s/<token>` (attachment) */
  downloadUrl: string;
  /** `<edge>/s/<token>?inline=1` when previewable */
  previewUrl: string | null;
  /** `<edge>/s/<token>/thumb` when the file has a thumbnail */
  thumbUrl: string | null;
}
