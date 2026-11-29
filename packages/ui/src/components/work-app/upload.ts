// Space uploads: which files a Space takes, checked before anything is sent (the server applies the same rules,
// @hermes/protocol UPLOAD_EXTENSIONS / MAX_UPLOAD_BYTES). Pure: no React, unit-tested in work.test.ts.
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, UPLOAD_EXTENSIONS } from "@hermes/protocol";

/** `accept` for the file input: ".pdf,.docx,…". */
export const UPLOAD_ACCEPT = UPLOAD_EXTENSIONS.map((e) => `.${e}`).join(",");
export type RejectReason = "type" | "size" | "empty" | "count";
export interface Rejected { name: string; reason: RejectReason }
/** Same file picked twice (or picked, then dropped) has the same key. */
export const fileKey = (f: Pick<File, "name" | "size" | "lastModified">) => `${f.name}:${f.size}:${f.lastModified}`;
const extOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");

/** Adds picked/dropped files to the current list: skips duplicates, rejects unsupported, empty, too-big and overflow ones. */
export function addUploads(current: File[], incoming: File[]): { files: File[]; rejected: Rejected[] } {
  const files = [...current];
  const seen = new Set(files.map(fileKey));
  const rejected: Rejected[] = [];
  for (const f of incoming) {
    const key = fileKey(f);
    if (seen.has(key)) continue;
    const reason: RejectReason | null =
      !(UPLOAD_EXTENSIONS as readonly string[]).includes(extOf(f.name)) ? "type"
        : f.size === 0 ? "empty"
          : f.size > MAX_UPLOAD_BYTES ? "size"
            : files.length >= MAX_UPLOAD_FILES ? "count"
              : null;
    if (reason) { rejected.push({ name: f.name, reason }); continue; }
    seen.add(key);
    files.push(f);
  }
  return { files, rejected };
}
