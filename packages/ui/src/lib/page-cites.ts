// "(p. 8)" in an answer about a PDF becomes a tappable page link when the model wrote it as plain text: if the reply
// holds exactly one PDF file (a `[name.pdf](hermes-file:<id>)` link), a bare "p. 8", "pp. 3-4" or "page 8" outside code
// and outside any existing link turns into `[p. 8](hermes-file:<id>#page=8)`. The reader then jumps to that page.

const PDF_LINK = /(?<!!)\[([^\]]*\.pdf)\]\(hermes-file:(f_[a-z2-7]{20})(?:#[^)]*)?\)/gi;
/** Code fences, inline code and Markdown links/images: left untouched. */
const SKIP = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]+>|https?:\/\/\S+/g;
const CITE = /(?<![\w.])(pp?\.|pages?|pages?\s+no\.)\s*(\d{1,4})(?:\s*[–-]\s*(\d{1,4}))?(?![\w])/gi;

/** The id of the one PDF the text links to, or null when there are none or several. */
export function singlePdfId(text: string): string | null {
  const ids = new Set<string>();
  for (const m of text.matchAll(PDF_LINK)) ids.add(m[2]!);
  return ids.size === 1 ? [...ids][0]! : null;
}

export function linkPageCites(text: string, id: string | null = singlePdfId(text)): string {
  if (!id || !/p(?:p|ages?)?\.?\s*\d/i.test(text)) return text;
  let out = "", at = 0;
  const plain = (s: string) => s.replace(CITE, (m, _w: string, a: string, _b?: string) => {
    const n = Number(a);
    return n >= 1 ? `[${m}](hermes-file:${id}#page=${n})` : m;
  });
  for (const m of text.matchAll(SKIP)) {
    out += plain(text.slice(at, m.index!)) + m[0];
    at = m.index! + m[0].length;
  }
  return out + plain(text.slice(at));
}

/** "Figure 3", "Fig. 3", "Table 2" mentioned in the text, as the labels a paper card knows (`Figure 3`, `Table 2`). */
export function mentionedFigures(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(Figure|Fig\.?|Table)\s+(\d{1,3})\b/gi)) {
    const label = `${/^t/i.test(m[1]!) ? "Table" : "Figure"} ${m[2]}`;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}
