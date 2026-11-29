// Splits a reply into markdown text, ```graph / ```chart blocks and live study cards, so graphs and cards render
// outside the prose styles (contract §4). Rule: a study object's card follows the block (paragraph, list, quote, table) that first
// mentions it; a line that is only the link becomes the card; each object gets one card per reply. Inline mentions stay
// in the sentence as styled links (fix spec edu-agent-cards A1).
import { findEduLinks, parseEduLink, splitGraphBlocks, type VisualParse } from "@hermes/client/edu";

export type ReplyPart =
  | { type: "md"; text: string }
  | { type: "graph"; lang: "graph" | "chart"; body: string; complete: boolean; parsed: VisualParse | null }
  | { type: "edu"; kind: string; id: string; label: string };

type EduPart = Extract<ReplyPart, { type: "edu" }>;

const LINK_LINE = /^[ \t]*(?:[-*][ \t]+)?\[([^\]\n]*)\]\((tavix-[a-z]+:[^)\s]+)\)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const INLINE_CODE = /`[^`\n]*`/g;

export function splitReply(markdown: string, opts: { streaming?: boolean } = {}): ReplyPart[] {
  const out: ReplyPart[] = [];
  const seen = new Set<string>();
  let pending: EduPart[] = [];
  const pushMd = (t: string) => {
    if (!t.trim()) return;
    const last = out[out.length - 1];
    if (last?.type === "md") last.text += `\n${t}`;
    else out.push({ type: "md", text: t });
  };
  const flushPending = () => { out.push(...pending); pending = []; };
  const parts = splitGraphBlocks(markdown);
  parts.forEach((part, pi) => {
    if (part.type === "graph") { out.push(part); return; }
    const lines = part.text.split("\n");
    let buf: string[] = [];
    let inFence = false;
    let inList = false;
    const endBlock = () => { pushMd(buf.join("\n")); buf = []; flushPending(); };
    lines.forEach((line, li) => {
      if (FENCE.test(line)) {
        if (!inFence && pending.length) endBlock();
        inFence = !inFence;
        buf.push(line);
        return;
      }
      if (inFence) { buf.push(line); return; }
      const m = LINK_LINE.exec(line);
      const link = m ? parseEduLink(m[2]!) : null;
      if (m && link) {
        const key = `${link.kind}:${link.id}`;
        if (seen.has(key)) return; // its card is already above
        seen.add(key);
        endBlock();
        out.push({ type: "edu", kind: link.kind, id: link.id, label: m[1]!.trim() || link.kind });
        return;
      }
      if (!line.trim()) {
        if (pending.length && !continuesList(lines, li, inList)) endBlock();
        else buf.push(line);
        return;
      }
      if (LIST_ITEM.test(line)) inList = true;
      else if (!/^[ \t]/.test(line)) inList = false;
      for (const l of findEduLinks(line.replace(INLINE_CODE, ""))) {
        const key = `${l.kind}:${l.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pending.push({ type: "edu", kind: l.kind, id: l.id, label: l.label.trim() || l.kind });
      }
      buf.push(line);
    });
    pushMd(buf.join("\n"));
    // The last block may still grow while streaming: its cards wait for a blank line or the end of the stream.
    if (pi < parts.length - 1 || !opts.streaming) flushPending();
  });
  return out;
}

/** A blank line inside a loose list (the next text is another item or an indented continuation) does not end it. */
function continuesList(lines: string[], at: number, inList: boolean): boolean {
  if (!inList) return false;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    return LIST_ITEM.test(l) || /^(?: {2,}|\t)/.test(l);
  }
  return false;
}
