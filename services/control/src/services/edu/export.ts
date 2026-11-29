// Exports (contract §2.1 Exports): csv / anki / md built here, and a standalone print-ready HTML page (KaTeX
// auto-render from jsDelivr, answer-key toggle) that the web print view and mobile expo-print both use.
import { createHash } from "node:crypto";
import type { QuizQuestion } from "@hermes/protocol";
import { expectedText } from "./check";
import { toCsv } from "./importer";

export const KATEX_VERSION = "0.16.11";
const KATEX = `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist`;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Small, safe Markdown → HTML (everything escaped first; math left as text for KaTeX). */
export function mdToHtml(md: string): string {
  const stash: string[] = [];
  const keep = (html: string) => `\u0000${stash.push(html) - 1}\u0000`;
  let src = md.replace(/\r\n?/g, "\n");
  src = src.replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code: string) => keep(`<pre><code>${esc(code)}</code></pre>`));
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (m) => keep(esc(m))).replace(/\$([^$\n]+?)\$/g, (m) => keep(esc(m)));
  src = src.replace(/`([^`\n]+)`/g, (_m, c: string) => keep(`<code>${esc(c)}</code>`));
  const inline = (s: string) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1<em>$2</em>").replace(/(^|\W)_([^_\n]+)_/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t: string, u: string) => `<a href="${u}">${t}</a>`);
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const block of src.split(/\n{2,}/)) {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l))) {
      const kind = /^\s*\d/.test(lines[0]!) ? "ol" : "ul";
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      for (const l of lines) out.push(`<li>${inline(l.replace(/^\s*([-*+]|\d+[.)])\s+/, ""))}</li>`);
      continue;
    }
    close();
    const h = /^(#{1,6})\s+(.*)$/.exec(lines[0]!);
    if (h && lines.length === 1) { out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`); continue; }
    if (lines.every((l) => l.startsWith(">"))) { out.push(`<blockquote>${lines.map((l) => inline(l.replace(/^>\s?/, ""))).join("<br>")}</blockquote>`); continue; }
    out.push(`<p>${lines.map(inline).join("<br>")}</p>`);
  }
  close();
  return out.join("\n").replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)]!);
}

const TOGGLE_JS = `document.addEventListener("DOMContentLoaded",function(){var k=document.getElementById("showkey");function s(){document.body.classList.toggle("show-key",!!(k&&k.checked))}if(k){k.addEventListener("change",s)}s();if(window.renderMathInElement){renderMathInElement(document.body,{delimiters:[{left:"$$",right:"$$",display:true},{left:"\\\\[",right:"\\\\]",display:true},{left:"$",right:"$",display:false},{left:"\\\\(",right:"\\\\)",display:false}],throwOnError:false})}document.body.setAttribute("data-ready","1")});`;
const TOGGLE_HASH = `'sha256-${createHash("sha256").update(TOGGLE_JS).digest("base64")}'`;
/** CSP for the print page: only our inline script (by hash) and KaTeX from jsDelivr. */
export const PRINT_CSP = `default-src 'none'; script-src ${TOGGLE_HASH} https://cdn.jsdelivr.net; style-src 'unsafe-inline' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self' data: https:; base-uri 'none'; form-action 'none'`;

export function printPage(o: { title: string; subtitle?: string; bodyHtml: string; hasKey: boolean; keyOn: boolean; lang?: string }): string {
  return `<!doctype html>
<html lang="${esc(o.lang ?? "en")}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · Vixi AI</title>
<link rel="stylesheet" href="${KATEX}/katex.min.css">
<script defer src="${KATEX}/katex.min.js"></script>
<script defer src="${KATEX}/contrib/mhchem.min.js"></script>
<script defer src="${KATEX}/contrib/auto-render.min.js"></script>
<script defer>${TOGGLE_JS}</script>
<style>
  :root { color-scheme: light; --ink: #16181d; --muted: #5b6270; --line: #d9dde4; --accent: #4f46e5; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; color: var(--ink); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 48px; }
  header { border-bottom: 2px solid var(--ink); padding-bottom: 12px; margin-bottom: 20px; }
  h1 { font-size: 24px; margin: 0 0 4px; } .sub { color: var(--muted); font-size: 13px; }
  .namebox { margin-top: 14px; border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; color: var(--muted); font-size: 13px; }
  .toolbar { display: flex; gap: 12px; align-items: center; margin: 0 0 16px; font-size: 14px; color: var(--muted); }
  .q { break-inside: avoid; page-break-inside: avoid; padding: 12px 0; border-bottom: 1px solid var(--line); }
  .q h3 { font-size: 15px; margin: 0 0 6px; display: flex; justify-content: space-between; gap: 12px; }
  .pts { color: var(--muted); font-weight: 400; white-space: nowrap; }
  .choices { list-style: none; padding-left: 4px; margin: 6px 0; } .choices li { margin: 3px 0; }
  .space { height: 90px; border: 1px dashed var(--line); border-radius: 6px; margin-top: 8px; }
  .key { display: none; margin-top: 8px; padding: 8px 10px; background: #eef2ff; border-left: 3px solid var(--accent); border-radius: 4px; }
  body.show-key .key { display: block; } body.show-key .space { display: none; }
  .card { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; break-inside: avoid; border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin: 8px 0; }
  .card .key { display: none; margin: 0; } body.show-key .card .key { display: block; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; } th, td { border: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f6f7f9; }
  pre { background: #f6f7f9; padding: 10px; border-radius: 6px; overflow-x: auto; } code { font-family: ui-monospace, Menlo, monospace; font-size: 13px; }
  footer { margin-top: 28px; color: var(--muted); font-size: 12px; }
  @media print { .toolbar { display: none; } main { padding: 0; } a { color: inherit; text-decoration: none; } }
  @page { margin: 16mm; }
</style>
</head>
<body${o.keyOn && o.hasKey ? ' class="show-key"' : ""}>
<main>
<header><h1>${esc(o.title)}</h1>${o.subtitle ? `<div class="sub">${esc(o.subtitle)}</div>` : ""}</header>
${o.hasKey ? `<div class="toolbar"><label><input type="checkbox" id="showkey"${o.keyOn ? " checked" : ""}> Show answer key</label></div>` : ""}
${o.bodyHtml}
<footer>Made with Vixi AI</footer>
</main>
</body>
</html>
`;
}

// ── quiz ───────────────────────────────────────────────────────────────────────
const letter = (i: number) => String.fromCharCode(97 + i);
export function quizMarkdown(title: string, qs: QuizQuestion[], withKey: boolean): string {
  const lines = [`# ${title}`, ""];
  qs.forEach((q, i) => {
    lines.push(`**${i + 1}.** ${q.prompt_md} _(${q.points ?? 1} pt${(q.points ?? 1) === 1 ? "" : "s"})_`, "");
    if (q.kind === "truefalse") lines.push("- True", "- False", "");
    else if (q.choices?.length) { q.choices.forEach((c, j) => lines.push(`- ${letter(j)}) ${c.md}`)); lines.push(""); }
  });
  if (withKey) {
    lines.push("## Answer key", "");
    qs.forEach((q, i) => {
      lines.push(`**${i + 1}.** ${expectedText(q) ?? "—"}${q.explanation_md ? ` — ${q.explanation_md}` : ""}`, "");
    });
  }
  return lines.join("\n");
}
export function quizCsv(qs: QuizQuestion[], withKey: boolean): string {
  const head = ["#", "kind", "points", "topic", "question", "choices", ...(withKey ? ["answer", "explanation"] : [])];
  return toCsv([head, ...qs.map((q, i) => [i + 1, q.kind, q.points ?? 1, q.topic ?? "", q.prompt_md, (q.choices ?? []).map((c, j) => `${letter(j)}) ${c.md}`).join(" | "),
    ...(withKey ? [expectedText(q) ?? "", q.explanation_md ?? ""] : [])])]);
}
export function quizHtmlBody(qs: QuizQuestion[], withKey: boolean, o: { nameBox?: boolean } = {}): string {
  const parts = o.nameBox ? ['<div class="namebox">Name: ______________________________ &nbsp; Date: ____________</div>'] : [];
  qs.forEach((q, i) => {
    const choices = q.kind === "truefalse" ? "<ul class=\"choices\"><li>○ True</li><li>○ False</li></ul>"
      : q.choices?.length ? `<ul class="choices">${q.choices.map((c, j) => `<li>○ ${letter(j)}) ${mdToHtml(c.md).replace(/^<p>|<\/p>$/g, "")}</li>`).join("")}</ul>` : '<div class="space"></div>';
    const key = withKey ? `<div class="key"><strong>Answer:</strong> ${mdToHtml(expectedText(q) ?? "—").replace(/^<p>|<\/p>$/g, "")}${q.explanation_md ? `<div>${mdToHtml(q.explanation_md)}</div>` : ""}</div>` : "";
    parts.push(`<section class="q"><h3><span>${i + 1}.</span><span class="pts">${q.points ?? 1} pt${(q.points ?? 1) === 1 ? "" : "s"}</span></h3>${mdToHtml(q.prompt_md)}${choices}${key}</section>`);
  });
  return parts.join("\n");
}

// ── deck ───────────────────────────────────────────────────────────────────────
export interface ExportCard { front_md: string; back_md: string; tags: string[] }
export const deckCsv = (cs: ExportCard[]) => toCsv([["front", "back", "tags"], ...cs.map((c) => [c.front_md, c.back_md, c.tags.join(" ")])]);
/** Anki "Notes in Plain Text" (File → Import): tab separated, HTML off, tags in column 3. */
export const deckAnki = (cs: ExportCard[]) => ["#separator:tab", "#html:false", "#tags column:3",
  ...cs.map((c) => [c.front_md, c.back_md, c.tags.join(" ")].map((f) => f.replace(/[\t\r\n]+/g, " ")).join("\t"))].join("\n") + "\n";
export const deckMarkdown = (title: string, cs: ExportCard[]) => [`# ${title}`, "", ...cs.flatMap((c, i) => [`**${i + 1}.** ${c.front_md}`, "", `> ${c.back_md.replace(/\n/g, "\n> ")}`, ""])].join("\n");
export const deckHtmlBody = (cs: ExportCard[]) => cs.map((c) => `<div class="card"><div>${mdToHtml(c.front_md)}</div><div class="key">${mdToHtml(c.back_md)}</div></div>`).join("\n");
