"use client";
// The code of a file chip, in the chat: a coding answer that wrote files shows the main file as a code block under its
// card ("Show code"), the way the user would otherwise have to open the file to see the function. Loaded lazily (the
// Markdown renderer is a lazy import: file cards live inside it). Text only, first 64 KB.
import { lazy, Suspense, useEffect, useState } from "react";
import { useT } from "../i18n/provider";
import { useApp } from "./app-root";

const Markdown = lazy(async () => ({ default: (await import("./markdown")).Markdown }));

export const INLINE_CODE_MAX = 64 * 1024;
const LANG: Record<string, string> = {
  py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "tsx", jsx: "jsx", json: "json", html: "html", css: "css",
  sh: "bash", bash: "bash", zsh: "bash", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift", c: "c", h: "c", cpp: "cpp", rb: "ruby", php: "php",
  sql: "sql", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml", md: "markdown", txt: "text", csv: "text",
};
/** The fence language of a file name, or null when the file is not something to show as code. */
export function codeLang(name: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return LANG[ext] ?? null;
}
/** Whether a file card offers "Show code": a small source or data file. Markdown and plain text are documents, not code. */
export function showsCode(name: string, size?: number): boolean {
  const l = codeLang(name);
  return !!l && l !== "markdown" && l !== "text" && (size ?? 0) > 0 && (size ?? 0) <= INLINE_CODE_MAX;
}

export function InlineCode({ id, name }: { id: string; name: string }) {
  const { client } = useApp();
  const t = useT("app.files.preview");
  const [text, setText] = useState<string | "loading" | "failed">("loading");
  useEffect(() => {
    const ctrl = new AbortController();
    client.fetchFile(id, { signal: ctrl.signal, headers: { range: `bytes=0-${INLINE_CODE_MAX - 1}` } })
      .then((r) => r.arrayBuffer())
      .then((b) => setText(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(b).subarray(0, INLINE_CODE_MAX))), () => { if (!ctrl.signal.aborted) setText("failed"); });
    return () => ctrl.abort();
  }, [client, id]);
  if (text === "failed") return <p className="pr-note">{t("failed")}</p>;
  if (text === "loading") return <span className="files-thumb-shimmer pr-code-skel" aria-busy="true" />;
  // A fence longer than any run of backticks inside the file, so the file can hold fences itself.
  const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return (
    <div className="pr-code" role="group" aria-label={name}>
      <div className="pr-code-name" dir="auto">{name}</div>
      <Suspense fallback={<pre>{text}</pre>}><Markdown text={`${ticks}${codeLang(name) ?? ""}\n${text.replace(/\n$/, "")}\n${ticks}`} document /></Suspense>
    </div>
  );
}
