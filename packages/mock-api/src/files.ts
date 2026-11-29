// Mock of the instance files API (docs/FILES.md §2) + the sidecar's chat rewrite (§3). In memory, per user.
import type http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileKindLabel, fileKindOf, fileMatchesQuery, fileQueryTerms, formatBytes } from "../../client/src/files.ts";
import { FILE_IMAGE_WIDTHS, FILE_ID_RE, FILE_LINK_EXPIRY_DAYS, FILE_LINK_MAX_PER_FILE, FILE_LINK_TOKEN_RE, fileLinkPreviewable, type FileInfo, type FileKind, type FileLink, type PublicFileLink } from "../../protocol/src/files.ts";

export const CHUNK_SIZE = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 512 * 1024 * 1024;
const TRASH_TTL_MS = 3600_000;
const ROOT = "/opt/data/files";

interface FileRec { info: FileInfo; data: Buffer; variants?: Map<string, Promise<Buffer | null>> }
interface UploadRec { name: string; size: number; mime: string; sessionId: string | null; chunks: Buffer[]; received: number; userId: string }

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export function newFileId(): string {
  const b = randomBytes(20);
  let s = "f_";
  for (let i = 0; i < 20; i++) s += B32[b[i]! & 31];
  return s;
}
const safeName = (n: string) => (n.replace(/[/\\\0]/g, "_").replace(/^\.+/, "").trim() || "file").slice(0, 200);

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf",
  txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", mp3: "audio/mpeg", wav: "audio/wav",
  mp4: "video/mp4", webm: "video/webm", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const mimeOf = (name: string, given?: string) => given || MIME_BY_EXT[(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()] || "application/octet-stream";

// ---------- generated sample outputs (a real PNG chart and a real one-page PDF) ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Buffer) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A small bar chart (RGB PNG). */
export function chartPng(w = 240, h = 140): Buffer {
  const bars = [0.35, 0.6, 0.45, 0.85, 0.7];
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const slot = Math.floor((x - 20) / 42);
      const inBar = x >= 20 && slot >= 0 && slot < bars.length && (x - 20) % 42 < 30 && y > h - 10 - bars[slot]! * (h - 30) && y < h - 10;
      const axis = y === h - 10 && x >= 12;
      const [r, g, b] = inBar ? [99, 102, 241] : axis ? [120, 120, 130] : [250, 250, 252];
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}
/** A minimal valid one-page PDF with a line of text. */
export function samplePdf(text = "Vixi AI report"): Buffer {
  const esc = text.replace(/[()\\]/g, "\\$&");
  const stream = `BT /F1 24 Tf 72 720 Td (${esc}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

type Json = (res: http.ServerResponse, status: number, body?: unknown) => void;
type Err = (res: http.ServerResponse, status: number, code: string, message: string) => void;

async function rawBody(req: http.IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const b = await rawBody(req, 1 << 20);
  try { return b && b.length ? JSON.parse(b.toString("utf8")) : {}; } catch { return {}; }
}

interface LinkRec { link: FileLink; userId: string; token: string }

/** `webUrl`/`edgeUrl`: where /s/<token> pages and bytes live (public file links, docs/FILES.md §6). */
export function createFileStore(opts: { json: Json; err: Err; webUrl?: () => string; edgeUrl?: () => string }) {
  const { json, err } = opts;
  const links = new Map<string, LinkRec>(); // token → link (the mock keeps the token; control only keeps its hash)
  const files = new Map<string, Map<string, FileRec>>(); // userId → id → file
  const trash = new Map<string, FileRec & { deletedAt: number; userId: string }>(); // id → soft-deleted file (Undo)
  const uploads = new Map<string, UploadRec>();
  const resolved = new Map<string, string>(); // `${userId}:${path}` → id
  // Files the mock agent "wrote" at a path (e.g. the cloud browser's screenshot, overwritten on every capture).
  // Resolving one copies its current bytes into a new stored file each time, like the real instance.
  const written = new Map<string, { data: Buffer; mime: string }>();
  const userFiles = (userId: string) => { let m = files.get(userId); if (!m) files.set(userId, (m = new Map())); return m; };

  // Strictly increasing createdAt: files made in the same millisecond still list in creation order (ids are random).
  let lastCreated = 0;
  const nextCreatedAt = () => new Date((lastCreated = Math.max(Date.now(), lastCreated + 1))).toISOString();
  function add(userId: string, f: { name: string; data: Buffer; mime?: string; direction: "in" | "out"; sessionId?: string | null }): FileInfo {
    const id = newFileId();
    const name = safeName(f.name);
    const mime = mimeOf(name, f.mime);
    const kind = fileKindOf(name, mime);
    const info: FileInfo = {
      id, name, mime, size: f.data.length, kind, direction: f.direction, path: `${ROOT}/${id}/${name}`,
      createdAt: nextCreatedAt(), sessionId: f.sessionId ?? null, sha256: createHash("sha256").update(f.data).digest("hex"),
      hasThumb: kind === "image", hasPreview: kind === "pdf",
      ...(kind === "pdf" ? { pages: 1 } : {}),
      ...(mime === "image/png" && f.data.length > 24 && f.data.readUInt32BE(12) === 0x49484452 ? { width: f.data.readUInt32BE(16), height: f.data.readUInt32BE(20) } : {}),
    };
    userFiles(userId).set(id, { info, data: f.data });
    return info;
  }
  const get = (userId: string, id: string) => (FILE_ID_RE.test(id) ? files.get(userId)?.get(id) ?? null : null);

  /** The sidecar's rewrite of `{message, attachments}` (docs/FILES.md §3) → stored message parts, or an error code. */
  function rewrite(userId: string, message: string, ids: string[]): { content: unknown[]; names: string[] } | { error: string } {
    const recs: FileRec[] = [];
    for (const id of ids) {
      const r = get(userId, id);
      if (!r) return { error: id };
      recs.push(r);
    }
    const lines = recs.map(({ info: f }) => {
      const what = f.kind === "image" ? `image${f.width ? ` ${f.width}×${f.height}` : ""}` : f.kind === "pdf" ? `PDF, ${f.pages ?? 1} page${(f.pages ?? 1) === 1 ? "" : "s"}` : fileKindLabel(f.kind);
      return `- ${f.name} | ${what}, ${formatBytes(f.size)} | ${f.path} | hermes-file:${f.id}`;
    });
    const digests = recs.filter((r) => r.info.kind !== "image").map(({ info, data }) => {
      const text = ["text", "code", "data", "spreadsheet"].includes(info.kind) ? data.toString("utf8").slice(0, 6000) : `(${fileKindLabel(info.kind)}; use file_inspect to read it)`;
      return `--- ${info.name} ---\n${text}`;
    });
    const content: unknown[] = [];
    if (message) content.push({ type: "text", text: message });
    content.push({ type: "text", text: `<attachments>\n${lines.join("\n")}\n</attachments>${digests.length ? "\n" + digests.join("\n\n") : ""}` });
    for (const r of recs.filter((x) => x.info.kind === "image").slice(0, 20)) {
      content.push({ type: "image_url", image_url: { url: `data:${r.info.mime};base64,${r.data.toString("base64")}` } });
    }
    return { content, names: recs.map((r) => r.info.name) };
  }

  const run = (cmd: string, args: string[]) => new Promise<boolean>((ok) => execFile(cmd, args, { timeout: 120_000 }, (e) => ok(!e)));
  /** Dev-only stand-ins for the instance's toolkit: macOS `sips` resizes (JPEG instead of WebP), LibreOffice makes the preview PDF. */
  function variant(rec: FileRec, key: string, make: (dir: string) => Promise<string | null>): Promise<Buffer | null> {
    const m = (rec.variants ??= new Map());
    let p = m.get(key);
    if (!p) {
      p = (async () => {
        const dir = await mkdtemp(join(tmpdir(), "mock-files-"));
        try { const out = await make(dir); return out ? await readFile(out) : null; } catch { return null; } finally { await rm(dir, { recursive: true, force: true }); }
      })();
      m.set(key, p);
    }
    return p;
  }
  const widthOf = (w: number) => FILE_IMAGE_WIDTHS.find((x) => x >= w) ?? FILE_IMAGE_WIDTHS[FILE_IMAGE_WIDTHS.length - 1]!;
  const extOf = (n: string) => n.match(/\.[^.]+$/)?.[0] ?? "";
  function resized(rec: FileRec, w: number) {
    return variant(rec, `img-${w}`, async (dir) => {
      const src = join(dir, "src" + extOf(rec.info.name));
      await writeFile(src, rec.data);
      const out = join(dir, "out.jpg");
      return (await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", String(w), src, "--out", out])) ? out : null;
    });
  }
  const OFFICE = /\.(docx?|odt|rtf|xlsx?|ods|pptx?|odp)$/i;
  function officePdf(rec: FileRec) {
    return variant(rec, "preview", async (dir) => {
      const src = join(dir, "doc" + extOf(rec.info.name));
      await writeFile(src, rec.data);
      return (await run("soffice", [`-env:UserInstallation=file://${dir}/profile`, "--headless", "--convert-to", "pdf", "--outdir", dir, src])) ? join(dir, "doc.pdf") : null;
    });
  }
  const sendBuf = (req: http.IncomingMessage, res: http.ServerResponse, rec: FileRec, data: Buffer, mime: string, name: string) =>
    send(req, res, { info: { ...rec.info, mime, name, size: data.length }, data }, false);

  function send(req: http.IncomingMessage, res: http.ServerResponse, rec: FileRec, download: boolean, extra: Record<string, string> = {}) {
    const { info, data } = rec;
    const active = /html|svg|xml|javascript/.test(info.mime);
    const headers: Record<string, string | number> = {
      "content-type": info.mime, "accept-ranges": "bytes", "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable", ...extra,
    };
    if (download || active) headers["content-disposition"] = `attachment; filename="${info.name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(info.name)}`;
    if (active) headers["content-security-policy"] = "sandbox";
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      if (start >= data.length || start > end) {
        res.writeHead(416, { "content-range": `bytes */${data.length}` });
        res.end();
        return;
      }
      start = Math.max(0, start); end = Math.max(start, end);
      res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${data.length}`, "content-length": end - start + 1 });
      res.end(data.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { ...headers, "content-length": data.length });
    res.end(req.method === "HEAD" ? undefined : data);
  }

  /** Handles `/hermes-cloud/files*` (inner edge path). Returns false when the path is not a files route. */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, userId: string): Promise<boolean> {
    if (inner !== "/hermes-cloud/files" && !inner.startsWith("/hermes-cloud/files/")) return false;
    const m = req.method ?? "GET";
    let mm: RegExpMatchArray | null;
    if (inner === "/hermes-cloud/files/uploads" && m === "POST") {
      const b = await jsonBody(req);
      const size = Number(b.size);
      if (!b.name || !Number.isInteger(size) || size < 0) { err(res, 400, "invalid", "name and size are required."); return true; }
      if (size === 0) { err(res, 400, "empty_file", `\u201c${String(b.name)}\u201d is empty (0 bytes), so there's nothing to send.`); return true; }
      if (size > MAX_FILE_BYTES) { err(res, 413, "too_large", `Files can be up to ${formatBytes(MAX_FILE_BYTES)}.`); return true; }
      const uploadId = "up_" + randomBytes(9).toString("hex");
      uploads.set(uploadId, { name: String(b.name), size, mime: typeof b.mime === "string" ? b.mime : "", sessionId: typeof b.sessionId === "string" ? b.sessionId : null, chunks: [], received: 0, userId });
      json(res, 200, { uploadId, chunkSize: CHUNK_SIZE, maxSize: MAX_FILE_BYTES });
      return true;
    }
    if ((mm = inner.match(/^\/hermes-cloud\/files\/uploads\/([^/]+)(\/complete)?$/))) {
      const up = uploads.get(decodeURIComponent(mm[1]!));
      if (!up || up.userId !== userId) { err(res, 404, "not_found", "No such upload."); return true; }
      const id = decodeURIComponent(mm[1]!);
      if (!mm[2] && m === "PUT") {
        const offset = Number(url.searchParams.get("offset"));
        if (offset !== up.received) {
          for await (const _ of req) { /* drain */ }
          json(res, 409, { error: { code: "offset_mismatch", message: `Expected offset ${up.received}.` }, received: up.received });
          return true;
        }
        const chunk = await rawBody(req, CHUNK_SIZE);
        if (!chunk) { err(res, 413, "chunk_too_large", `Chunks can be up to ${CHUNK_SIZE} bytes.`); return true; }
        if (up.received + chunk.length > up.size) { err(res, 400, "size_mismatch", "More bytes than announced."); return true; }
        up.chunks.push(chunk);
        up.received += chunk.length;
        json(res, 200, { received: up.received });
        return true;
      }
      if (mm[2] && m === "POST") {
        const b = await jsonBody(req);
        if (up.received !== up.size) { err(res, 400, "size_mismatch", `Received ${up.received} of ${up.size} bytes.`); return true; }
        const data = Buffer.concat(up.chunks);
        if (typeof b.sha256 === "string" && b.sha256 && b.sha256.toLowerCase() !== createHash("sha256").update(data).digest("hex")) {
          err(res, 400, "checksum_mismatch", "Checksum does not match."); return true;
        }
        uploads.delete(id);
        json(res, 200, add(userId, { name: up.name, data, mime: up.mime, direction: "in", sessionId: up.sessionId }));
        return true;
      }
      if (!mm[2] && m === "DELETE") { uploads.delete(id); json(res, 200, { ok: true }); return true; }
      err(res, 405, "invalid", `${m} not allowed`);
      return true;
    }
    if (inner === "/hermes-cloud/files" && m === "POST") {
      const name = url.searchParams.get("name");
      if (!name) { err(res, 400, "invalid", "name is required."); return true; }
      const data = await rawBody(req, CHUNK_SIZE);
      if (!data) { err(res, 413, "too_large", "Use the chunked upload for files over 8 MiB."); return true; }
      if (!data.length) { err(res, 400, "empty_file", `\u201c${name}\u201d is empty (0 bytes), so there's nothing to send.`); return true; }
      json(res, 200, add(userId, { name, data, mime: url.searchParams.get("mime") ?? undefined, direction: "in", sessionId: url.searchParams.get("sessionId") }));
      return true;
    }
    if (inner === "/hermes-cloud/files" && m === "GET") {
      const session = url.searchParams.get("session");
      const direction = url.searchParams.get("direction");
      const limit = Math.min(1000, Number(url.searchParams.get("limit") ?? 100) || 100);
      const terms = fileQueryTerms(url.searchParams.get("q"));
      const kinds = new Set((url.searchParams.get("kind") ?? "").split(",").map((k) => k.trim()).filter(Boolean) as FileKind[]);
      const before = url.searchParams.get("before");
      const beforeId = url.searchParams.get("beforeId");
      // Newest first by (createdAt, id) desc, like the instance: a restored file keeps its place (Map order doesn't count).
      const key = (f: { createdAt: string; id: string }) => `${f.createdAt}\u0000${f.id}`;
      const cursor = before ? (beforeId ? key({ createdAt: before, id: beforeId }) : `${before}\u0000`) : null;
      const list = [...userFiles(userId).values()].map((r) => r.info)
        .sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0))
        .filter((f) => (!session || f.sessionId === session) && (!direction || f.direction === direction)
          && (!kinds.size || kinds.has(f.kind)) && fileMatchesQuery(f.name, f.kind, terms)
          && (!cursor || key(f) < cursor));
      json(res, 200, { files: list.slice(0, limit), more: list.length > limit });
      return true;
    }
    if (inner === "/hermes-cloud/files/resolve" && m === "POST") {
      const b = await jsonBody(req);
      const path = typeof b.path === "string" ? b.path : "";
      if (!path.startsWith("/") || path.includes("..")) { err(res, 400, "invalid", "An absolute path is required."); return true; }
      if (/(^|\/)(\.env|auth\.json|secrets?|\.ssh|state\.db)(\/|$)/i.test(path)) { err(res, 403, "forbidden", "That path can't be shared."); return true; }
      const w = written.get(path);
      if (w) {
        const info = add(userId, { name: path.split("/").pop() || "file", data: w.data, mime: w.mime, direction: "out" });
        json(res, 200, info);
        return true;
      }
      const key = `${userId}:${path}`;
      const known = resolved.get(key);
      if (known && get(userId, known)) { json(res, 200, get(userId, known)!.info); return true; }
      const name = path.split("/").pop() || "file";
      const kind = fileKindOf(name);
      const data = kind === "image" ? chartPng() : kind === "pdf" ? samplePdf(name) : Buffer.from(`Contents of ${path}\n`);
      const info = add(userId, { name, data, mime: kind === "image" ? "image/png" : undefined, direction: "out" });
      resolved.set(key, info.id);
      json(res, 200, info);
      return true;
    }
    if ((mm = inner.match(/^\/hermes-cloud\/files\/([^/]+)\/restore$/)) && m === "POST") {
      const id = decodeURIComponent(mm[1]!);
      const t = trash.get(id);
      if (!t || t.userId !== userId || Date.now() - t.deletedAt > TRASH_TTL_MS) { trash.delete(id); err(res, 404, "not_found", "This file can't be brought back anymore."); return true; }
      trash.delete(id);
      userFiles(userId).set(id, { info: t.info, data: t.data });
      json(res, 200, t.info);
      return true;
    }
    if ((mm = inner.match(/^\/hermes-cloud\/files\/([^/]+)(\/meta|\/thumb|\/img|\/preview)?$/))) {
      const rec = get(userId, decodeURIComponent(mm[1]!));
      if (!rec) { err(res, 404, "not_found", "No such file."); return true; }
      if (!mm[2] && (m === "GET" || m === "HEAD")) { send(req, res, rec, url.searchParams.get("download") === "1"); return true; }
      if (mm[2] === "/meta" && m === "GET") { json(res, 200, rec.info); return true; }
      if ((mm[2] === "/thumb" || mm[2] === "/img") && m === "GET") {
        if (!rec.info.hasThumb) { err(res, 404, "no_thumbnail", "No thumbnail for this file."); return true; }
        const w = widthOf(Number(url.searchParams.get("w") ?? 512) || 512);
        // /thumb keeps returning the stored bytes (older mock tests rely on it); /img is the resized rendition.
        const out = mm[2] === "/img" && rec.info.kind === "image" && rec.info.mime !== "image/svg+xml" ? await resized(rec, w) : null;
        if (out) sendBuf(req, res, rec, out, "image/jpeg", "thumb.jpg"); else send(req, res, rec, false);
        return true;
      }
      if (mm[2] === "/preview" && (m === "GET" || m === "HEAD")) {
        if (rec.info.kind === "pdf") { send(req, res, rec, false); return true; }
        // Office files: LibreOffice once per file when installed (like the instance); else no preview.
        const pdf = OFFICE.test(rec.info.name) ? await officePdf(rec) : null;
        if (!pdf) { err(res, 404, "no_preview", "There's no preview for this kind of file."); return true; }
        sendBuf(req, res, rec, pdf, "application/pdf", rec.info.name.replace(/\.[^.]+$/, "") + ".pdf");
        return true;
      }
      if (!mm[2] && m === "DELETE") {
        userFiles(userId).delete(rec.info.id);
        for (const l of links.values()) if (l.userId === userId && l.link.fileId === rec.info.id && !l.link.revokedAt) l.link.revokedAt = new Date().toISOString();
        trash.set(rec.info.id, { ...rec, deletedAt: Date.now(), userId });
        json(res, 200, { ok: true, restorableUntil: new Date(Date.now() + TRASH_TTL_MS).toISOString() });
        return true;
      }
    }
    err(res, 404, "not_found", `No route ${m} ${inner}`);
    return true;
  }

  // ---- public links (docs/FILES.md §6): owner routes under /hermes-cloud/files, public resolve + bytes ----
  const live = (l: LinkRec) => !l.link.revokedAt && Date.parse(l.link.expiresAt) > Date.now();
  const activeOf = (userId: string, fileId?: string) => [...links.values()].filter((l) => l.userId === userId && live(l) && (!fileId || l.link.fileId === fileId))
    .map((l) => l.link).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  async function handleLinks(req: http.IncomingMessage, res: http.ServerResponse, inner: string, userId: string): Promise<boolean> {
    const m = req.method ?? "GET";
    let mm: RegExpMatchArray | null;
    if (inner === "/hermes-cloud/files/links" && m === "GET") { json(res, 200, { links: activeOf(userId) }); return true; }
    if ((mm = inner.match(/^\/hermes-cloud\/files\/links\/([^/]+)$/)) && m === "DELETE") {
      const l = [...links.values()].find((x) => x.link.id === mm![1] && x.userId === userId);
      if (!l) { err(res, 404, "not_found", "no such link"); return true; }
      l.link.revokedAt ??= new Date().toISOString();
      json(res, 200, { ok: true });
      return true;
    }
    if ((mm = inner.match(/^\/hermes-cloud\/files\/([^/]+)\/links$/))) {
      const rec = get(userId, decodeURIComponent(mm[1]!));
      if (!rec) { err(res, 404, "not_found", "No such file."); return true; }
      if (m === "GET") { json(res, 200, { links: activeOf(userId, rec.info.id) }); return true; }
      if (m !== "POST") { err(res, 405, "invalid", "method not allowed"); return true; }
      const b = await jsonBody(req);
      const days = b.expiresInDays ?? 7;
      if (!(FILE_LINK_EXPIRY_DAYS as readonly unknown[]).includes(days)) { err(res, 400, "invalid", "expiresInDays must be 1, 7 or 30"); return true; }
      if (activeOf(userId, rec.info.id).length >= FILE_LINK_MAX_PER_FILE) { err(res, 409, "too_many_links", `This file already has ${FILE_LINK_MAX_PER_FILE} active links. Stop sharing one first.`); return true; }
      const token = randomBytes(32).toString("base64url");
      const { id: fileId, name, size, mime, kind } = rec.info;
      const link: FileLink = {
        id: crypto.randomUUID(), fileId, url: `${(opts.webUrl?.() ?? "http://localhost:3000").replace(/\/$/, "")}/s/${token}`,
        createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + Number(days) * 86_400_000).toISOString(), revokedAt: null,
        opens: 0, lastOpenedAt: null, createdBy: b.createdBy === "agent" ? "agent" : "user", name, size, mime, kind,
      };
      links.set(token, { link, userId, token });
      json(res, 200, link);
      return true;
    }
    return false;
  }

  /** Control's `GET /v1/public/file-links/<token>`. */
  function publicLink(res: http.ServerResponse, token: string): void {
    const l = FILE_LINK_TOKEN_RE.test(token) ? links.get(token) : undefined;
    const pageUrl = `${(opts.webUrl?.() ?? "http://localhost:3000").replace(/\/$/, "")}/s/${token}`;
    res.setHeader("cache-control", "no-store");
    if (!l) { json(res, 404, { error: { code: "not_found", message: "This link isn't available.", details: { pageUrl } } }); return; }
    if (l.link.revokedAt) { json(res, 410, { error: { code: "revoked", message: "This link isn't available.", details: { pageUrl } } }); return; }
    if (!live(l)) { json(res, 410, { error: { code: "expired", message: "This link has expired.", details: { pageUrl } } }); return; }
    const dl = `${(opts.edgeUrl?.() ?? "").replace(/\/$/, "")}/s/${token}`;
    const rec = get(l.userId, l.link.fileId);
    const previewable = fileLinkPreviewable(l.link.mime);
    const body: PublicFileLink = {
      name: l.link.name, size: l.link.size, mime: l.link.mime, kind: l.link.kind, hasThumb: !!rec?.info.hasThumb, expiresAt: l.link.expiresAt,
      previewable, downloadUrl: dl, previewUrl: previewable ? `${dl}?inline=1` : null, thumbUrl: rec?.info.hasThumb ? `${dl}/thumb` : null,
    };
    json(res, 200, body);
  }

  /** The edge's `GET /s/<token>[/thumb]`: no auth, no cache; browsers are sent to the page when the link is gone. */
  function publicBytes(req: http.IncomingMessage, res: http.ServerResponse, url: URL): boolean {
    const mm = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{43})(\/thumb)?$/);
    if (!mm) return false;
    const l = links.get(mm[1]!);
    const rec = l && live(l) ? get(l.userId, l.link.fileId) : null;
    if (!l || !rec) {
      if (String(req.headers.accept ?? "").includes("text/html") && l) { res.writeHead(303, { location: l.link.url, "cache-control": "no-store" }).end(); return true; }
      err(res, l ? 410 : 404, l ? (l.link.revokedAt ? "revoked" : "expired") : "not_found", "This link isn't available.");
      return true;
    }
    const range = req.headers.range;
    if (req.method === "GET" && !mm[2] && (!range || range.startsWith("bytes=0-"))) { l.link.opens++; l.link.lastOpenedAt = new Date().toISOString(); }
    const inline = url.searchParams.get("inline") === "1" && fileLinkPreviewable(rec.info.mime);
    send(req, res, rec, !inline && !mm[2], { "cache-control": "no-store", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "cross-origin" });
    return true;
  }

  return {
    handle: async (req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, userId: string) => (await handleLinks(req, res, inner, userId)) || handle(req, res, inner, url, userId),
    add, get, rewrite, publicLink, publicBytes,
    reset() { files.clear(); trash.clear(); uploads.clear(); resolved.clear(); written.clear(); links.clear(); },
    /** The mock agent writes a file at an instance path (resolvable with files/resolve). */
    write(path: string, data: Buffer, mime: string) { written.set(path, { data, mime }); },
  };
}
