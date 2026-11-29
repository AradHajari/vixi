// Files on the device (docs/FILES.md §2, §5): downloads with the bearer into the cache dir (RN <Image> can't send
// auth headers), metadata cache, open / share, and a ranged reader so uploads never hold a whole file in memory.
import type { FileInfo } from "@hermes/client";
import { Directory, File, FileMode, Paths, type FileHandle } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { hermes } from "./hermes";
import { cacheName } from "./files";

const root = () => new Directory(Paths.cache, "hermes-files");

const metas = new Map<string, Promise<FileInfo>>();
const resolved = new Map<string, Promise<FileInfo>>();
const downloads = new Map<string, Promise<string>>();

function memo<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = map.get(key);
  if (!p) {
    p = make();
    map.set(key, p);
    p.catch(() => { if (map.get(key) === p) map.delete(key); });
  }
  return p;
}

/**
 * Removes every downloaded chat file and thumbnail, and forgets the metadata cache. Called when an account leaves this phone
 * (sign-out, forced sign-out, account deletion): the cache holds that account's files in readable form (security review M13).
 */
export async function wipeFileCache(): Promise<void> {
  metas.clear(); resolved.clear(); downloads.clear();
  try { const d = root(); if (d.exists) d.delete(); } catch { /* nothing to remove, or already gone */ }
}

export const fileMeta = (id: string) => memo(metas, id, () => hermes.fileMeta(id));

/** An upstream `MEDIA:/abs/path` → a registered output file (files/resolve). */
export function resolveMedia(path: string): Promise<FileInfo> {
  return memo(resolved, path, async () => {
    const info = await hermes.resolveFile(path);
    metas.set(info.id, Promise.resolve(info));
    return info;
  });
}

/**
 * Local file:// URI of a stored file (or its thumbnail), downloaded once per app run with the bearer. The content of
 * an id never changes, so a file already in the cache is reused across runs.
 */
export function cachedFile(id: string, opts: { thumb?: boolean; name?: string } = {}): Promise<string> {
  const thumb = !!opts.thumb;
  return memo(downloads, `${id}${thumb ? ":thumb" : ""}`, async () => {
    const name = thumb ? "thumb.webp" : cacheName(opts.name ?? (await fileMeta(id)).name);
    const dir = new Directory(root(), id);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const dest = new File(dir, name);
    if (dest.exists && (dest.size ?? 0) > 0) return dest.uri;
    const headers = await hermes.authHeaders();
    try {
      const f = await File.downloadFileAsync(hermes.fileUrl(id, { thumb }), dest, { headers, idempotent: true });
      return f.uri;
    } catch (e) {
      // Android streams straight into the destination: don't leave a partial file that looks cached next time.
      try { if (dest.exists) dest.delete(); } catch { /* ignore */ }
      throw e;
    }
  });
}

/** Opens a stored file: the system preview (Quick Look / a viewer app) when possible, else the share sheet. */
export async function openFile(id: string, info?: Pick<FileInfo, "name" | "mime"> | null): Promise<void> {
  const meta = info ?? (await fileMeta(id));
  const uri = await cachedFile(id, { name: meta.name });
  const file = new File(uri);
  try {
    if (await file.canPreview({ mimeType: meta.mime || undefined })) {
      await file.preview({ title: meta.name, mimeType: meta.mime || undefined });
      return;
    }
  } catch { /* no viewer: share instead */ }
  await shareFile(id, meta);
}

/** Share sheet for a stored file (Save to Files / Save Image / send to another app). */
export async function shareFile(id: string, info?: Pick<FileInfo, "name" | "mime"> | null): Promise<void> {
  const meta = info ?? (await fileMeta(id));
  const uri = await cachedFile(id, { name: meta.name });
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
  await Sharing.shareAsync(uri, { mimeType: meta.mime || undefined, dialogTitle: meta.name });
}

/** Size of a local file (pickers don't always report it). */
export function localSize(uri: string): number {
  try { return new File(uri).size ?? 0; } catch { return 0; }
}

/**
 * A `(start, end) => bytes` reader over a local file for HermesClient.uploadFile: one open handle, one slice (≤ 8 MiB)
 * in memory at a time, so a 500 MB video uploads without loading it whole. Call `close()` when the upload settles.
 */
export function rangeReader(uri: string): { read: (start: number, end: number) => Promise<Uint8Array>; close: () => void } {
  let handle: FileHandle | null = null;
  return {
    read: async (start, end) => {
      handle ??= new File(uri).open(FileMode.ReadOnly);
      handle.offset = start;
      const want = end - start;
      const out = await handle.readBytes(want);
      if (out.byteLength !== want) throw new Error(`Couldn't read the file (got ${out.byteLength} of ${want} bytes).`);
      return out;
    },
    close: () => { try { handle?.close(); } catch { /* already closed */ } handle = null; },
  };
}
