// Token-aware chunker. Input is markdown-ish text (connectors and extractors emit `#` headings). Each chunk keeps its
// heading path ("Handbook > Travel > Per diem") so retrieval and citations know where it came from, and chunks never
// cross a heading. Long paragraphs split on sentences, then words; consecutive chunks of a section overlap slightly.

export interface Chunk { ord: number; heading: string | null; text: string; tokens: number }
export interface ChunkOptions { maxTokens?: number; overlapTokens?: number }

/** Rough BPE-like token estimate (≈ what Claude/Titan tokenizers give for English prose, within ~15%). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const words = text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  const punct = text.match(/[^\s\p{L}\p{N}]/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(Math.max(words * 1.3 + punct * 0.5, text.length / 4)));
}

function sentences(p: string): string[] {
  const out = p.match(/[^.!?\n]+(?:[.!?]+["')\]]?|\n|$)\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [p];
  return out.length ? out : [p];
}

function splitLong(p: string, max: number): string[] {
  if (estimateTokens(p) <= max) return [p];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences(p)) {
    if (estimateTokens(s) > max) {
      if (cur) { out.push(cur); cur = ""; }
      // A "word" with no whitespace (minified blob, base64, repeated characters) can still exceed the budget: cut it by
      // length so no chunk (and so no model prompt) can be arbitrarily large. 2 chars/token is the worst case above.
      const words = s.split(/\s+/).flatMap((word) => {
        if (estimateTokens(word) <= max) return [word];
        const n = Math.max(40, max * 2), cut: string[] = [];
        for (let i = 0; i < word.length; i += n) cut.push(word.slice(i, i + n));
        return cut;
      });
      let w = "";
      for (const word of words) {
        if (w && estimateTokens(`${w} ${word}`) > max) { out.push(w); w = word; } else w = w ? `${w} ${word}` : word;
      }
      if (w) out.push(w);
      continue;
    }
    if (cur && estimateTokens(`${cur} ${s}`) > max) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

function tail(text: string, tokens: number): string {
  if (tokens <= 0) return "";
  const ss = sentences(text);
  let out = "";
  for (let i = ss.length - 1; i >= 0; i--) {
    const next = out ? `${ss[i]} ${out}` : ss[i]!;
    if (estimateTokens(next) > tokens) break;
    out = next;
  }
  return out;
}

export function chunkText(text: string, opts: ChunkOptions = {}): Chunk[] {
  const max = opts.maxTokens ?? 300;
  const overlap = opts.overlapTokens ?? 40;
  const stack: Array<{ level: number; title: string }> = [];
  const sections: Array<{ heading: string | null; paras: string[] }> = [{ heading: null, paras: [] }];
  let para: string[] = [];
  const flush = () => {
    const p = para.join("\n").trim();
    if (p) sections[sections.length - 1]!.paras.push(p);
    para = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
      stack.push({ level, title: h[2]!.trim() });
      sections.push({ heading: stack.map((s) => s.title).join(" > "), paras: [] });
    } else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();

  const chunks: Chunk[] = [];
  for (const sec of sections) {
    // Pieces leave room for the overlap carried from the previous chunk.
    const pieces = sec.paras.flatMap((p) => splitLong(p, Math.max(20, max - overlap)));
    let cur = "";
    for (const piece of pieces) {
      if (cur && estimateTokens(`${cur}\n\n${piece}`) > max) {
        chunks.push({ ord: chunks.length, heading: sec.heading, text: cur, tokens: estimateTokens(cur) });
        const carry = tail(cur, overlap);
        cur = carry && estimateTokens(`${carry}\n\n${piece}`) <= max ? `${carry}\n\n${piece}` : piece;
      } else cur = cur ? `${cur}\n\n${piece}` : piece;
    }
    if (cur.trim()) chunks.push({ ord: chunks.length, heading: sec.heading, text: cur, tokens: estimateTokens(cur) });
  }
  return chunks;
}
