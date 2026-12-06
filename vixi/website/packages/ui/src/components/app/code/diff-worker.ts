// Worker: parses a unified diff and syntax-highlights both sides of every file off the main thread, so a large diff never
// drops a frame while the chat streams. The same `renderDiff` runs on the main thread when Workers are unavailable.
import hljs from "highlight.js/lib/common";
import { escapeHtml, langOf, parseDiff, splitHighlighted, type DiffFile } from "./diff-core";

function highlight(lines: string[], lang: string | null): string[] {
  const src = lines.join("\n");
  if (!lang || src.length > 400_000) return lines.map(escapeHtml);
  try {
    const html = hljs.highlight(src, { language: lang, ignoreIllegals: true }).value;
    const out = splitHighlighted(html);
    return out.length === lines.length ? out : lines.map(escapeHtml);
  } catch { return lines.map(escapeHtml); }
}

export function renderDiff(text: string): DiffFile[] {
  const files = parseDiff(text);
  for (const f of files) {
    const lang = langOf(f.path);
    for (const h of f.hunks) {
      const oldSide = h.lines.filter((l) => l.kind !== "add");
      const newSide = h.lines.filter((l) => l.kind !== "del");
      const o = highlight(oldSide.map((l) => l.text), lang), n = highlight(newSide.map((l) => l.text), lang);
      oldSide.forEach((l, i) => { l.html = o[i]; });
      newSide.forEach((l, i) => { l.html = n[i]; });   // context lines take the new side's markup
    }
  }
  return files;
}

if (typeof self !== "undefined" && typeof (self as unknown as { document?: unknown }).document === "undefined" && typeof (self as unknown as { postMessage?: unknown }).postMessage === "function") {
  self.onmessage = (e: MessageEvent<{ id: number; text: string }>) => {
    const { id, text } = e.data;
    try { (self as unknown as Worker).postMessage({ id, files: renderDiff(text) }); }
    catch (err) { (self as unknown as Worker).postMessage({ id, error: String(err) }); }
  };
}
