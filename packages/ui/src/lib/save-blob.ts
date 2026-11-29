import { getHost } from "../platform/host";

/** Saves a downloaded file: the installed apps' save dialog (a webview cannot download), else a plain link. */
export async function saveBlob(name: string, blob: Blob) {
  const save = getHost().saveFile;
  if (save) { await save(name, blob); return; }
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/** The file name from a content-disposition header, else `fallback`. */
export function dispositionName(header: string | null, fallback: string): string {
  const m = header?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return m?.[1] ? decodeURIComponent(m[1]) : fallback;
}
