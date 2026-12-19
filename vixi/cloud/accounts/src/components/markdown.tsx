import type { ReactNode } from "react";

/**
 * A small Markdown renderer for shared chats and files. It builds React elements, never an HTML
 * string, so text from an agent cannot inject markup on this origin. Covers what chat replies use:
 * headings, paragraphs, lists, quotes, fenced code, tables, rules, and inline code, bold, italics,
 * strikethrough and links. Links are http(s) or mailto only; images become a labelled link
 * instead of loading a remote picture into the reader's browser.
 */

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

function safeHref(url: string): string | null {
  const u = url.trim();
  return SAFE_URL.test(u) ? u : null;
}

// One alternation, tried left to right at each position.
const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\*([^*\s][^*]*?)\*|(?<![A-Za-z0-9])_([^_\s][^_]*?)_(?![A-Za-z0-9])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

export function renderInline(text: string, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  const key = () => `${keyPrefix}-${n++}`;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    last = at + m[0].length;
    const node = inlineToken(m, key);
    if (node !== null) out.push(node);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** One INLINE match as an element; which group matched says what it is. */
function inlineToken(m: RegExpMatchArray, key: () => string): ReactNode {
  if (m[1] !== undefined) return <code key={key()}>{m[2]}</code>;
  if (m[4] !== undefined) return imageToken(m[4], m[3], key);
  if (m[6] !== undefined) return linkToken(m[6], m[5], key);
  if (m[7] !== undefined || m[8] !== undefined) return <strong key={key()}>{renderInline(m[7] ?? m[8] ?? "", key())}</strong>;
  if (m[9] !== undefined) return <del key={key()}>{renderInline(m[9], key())}</del>;
  if (m[10] !== undefined || m[11] !== undefined) return <em key={key()}>{renderInline(m[10] ?? m[11] ?? "", key())}</em>;
  if (m[12] !== undefined) {
    return (
      <a key={key()} href={m[12]} rel="nofollow noopener noreferrer" target="_blank">
        {m[12]}
      </a>
    );
  }
  return null;
}

/** An image becomes a labelled link to it, never a remote picture loaded here. */
function imageToken(url: string, alt: string | undefined, key: () => string): ReactNode {
  const href = safeHref(url);
  const label = `Image${alt ? `: ${alt}` : ""}`;
  return href ? (
    <a key={key()} href={href} rel="nofollow noopener noreferrer" target="_blank">
      {label}
    </a>
  ) : (
    <span key={key()}>[{label}]</span>
  );
}

function linkToken(url: string, text: string | undefined, key: () => string): ReactNode {
  const href = safeHref(url);
  const inner = renderInline(text ?? "", key());
  return href ? (
    <a key={key()} href={href} rel="nofollow noopener noreferrer" target="_blank">
      {inner}
    </a>
  ) : (
    <span key={key()}>{inner}</span>
  );
}

/** Inline text with single newlines kept as line breaks. */
function lines(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  for (const line of text.split("\n")) {
    if (i > 0) out.push(<br key={`${keyPrefix}-br${i}`} />);
    out.push(...renderInline(line, `${keyPrefix}-${i}`));
    i++;
  }
  return out;
}

const FENCE = /^ {0,3}(```+|~~~+)\s*([\w+#.-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}

function isBlockStart(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || BULLET.test(line) || ORDERED.test(line);
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={className ?? "md"}>{renderBlocks(text.replace(/\r\n?/g, "\n").split("\n"), "b")}</div>;
}

/** Where block parsing stands: the lines, the next one to read, and a fresh React key per call. */
interface Cursor {
  src: string[];
  i: number;
  key: () => string;
}

/** Each returns the block starting at `line` (moving `c.i` past it), or null when it isn't that kind. */
type BlockParser = (line: string, c: Cursor) => ReactNode | null;

function renderBlocks(src: string[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let n = 0;
  const c: Cursor = { src, i: 0, key: () => `${keyPrefix}${n++}` };
  while (c.i < src.length) {
    const line = src[c.i] ?? "";
    if (!line.trim()) {
      c.i++;
      continue;
    }
    out.push(block(line, c));
  }
  return out;
}

function block(line: string, c: Cursor): ReactNode {
  for (const parse of BLOCKS) {
    const node = parse(line, c);
    if (node !== null) return node;
  }
  return paragraphBlock(c);
}

const fenceBlock: BlockParser = (line, c) => {
  const fence = FENCE.exec(line);
  if (!fence) return null;
  const close = fence[1] ?? "```";
  const body: string[] = [];
  c.i++;
  while (c.i < c.src.length && !(c.src[c.i] ?? "").trim().startsWith(close)) body.push(c.src[c.i++] ?? "");
  c.i++;
  return (
    <pre key={c.key()} data-lang={fence[2] || undefined}>
      <code>{body.join("\n")}</code>
    </pre>
  );
};

const headingBlock: BlockParser = (line, c) => {
  const heading = HEADING.exec(line);
  if (!heading) return null;
  const level = Math.min(6, (heading[1] ?? "#").length);
  const Tag = `h${level}` as "h1";
  c.i++;
  return <Tag key={c.key()}>{renderInline(heading[2] ?? "", c.key())}</Tag>;
};

const ruleBlock: BlockParser = (line, c) => {
  if (!RULE.test(line)) return null;
  c.i++;
  return <hr key={c.key()} />;
};

const quoteBlock: BlockParser = (line, c) => {
  if (!QUOTE.test(line)) return null;
  const body: string[] = [];
  while (c.i < c.src.length && QUOTE.test(c.src[c.i] ?? "")) body.push((c.src[c.i++] ?? "").replace(QUOTE, ""));
  return <blockquote key={c.key()}>{renderBlocks(body, c.key())}</blockquote>;
};

const listBlock: BlockParser = (line, c) => {
  const ordered = ORDERED.exec(line);
  if (!BULLET.test(line) && !ordered) return null;
  const items = listItems(c, ordered ? ORDERED : BULLET, ordered ? 3 : 2);
  const children = items.map((item) => <li key={c.key()}>{lines(item.join("\n"), c.key())}</li>);
  const start = ordered ? Number(ordered[2]) : 1;
  return ordered ? (
    <ol key={c.key()} start={start !== 1 ? start : undefined}>
      {children}
    </ol>
  ) : (
    <ul key={c.key()}>{children}</ul>
  );
};

/** A list's items: each marker line, plus the indented lines that continue it. */
function listItems(c: Cursor, re: RegExp, textGroup: number): string[][] {
  const items: string[][] = [];
  while (c.i < c.src.length) {
    const cur = c.src[c.i] ?? "";
    const m = re.exec(cur);
    if (m) {
      items.push([m[textGroup] ?? ""]);
    } else if (cur.trim() && /^\s+/.test(cur) && items.length) {
      items.at(-1)?.push(cur.trim());
    } else break;
    c.i++;
  }
  return items;
}

const tableBlock: BlockParser = (line, c) => {
  if (!line.includes("|") || !TABLE_SEP.test(c.src[c.i + 1] ?? "")) return null;
  const head = cells(line);
  c.i += 2;
  const rows: string[][] = [];
  while (c.i < c.src.length && (c.src[c.i] ?? "").includes("|") && (c.src[c.i] ?? "").trim()) rows.push(cells(c.src[c.i++] ?? ""));
  const { key } = c;
  return (
    <div key={key()} className="md-table">
      <table>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={key()}>{renderInline(cell, key())}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={key()}>
              {head.map((_, ci) => (
                <td key={key()}>{renderInline(r[ci] ?? "", key())}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

function paragraphBlock(c: Cursor): ReactNode {
  const para: string[] = [];
  while (c.i < c.src.length && (c.src[c.i] ?? "").trim() && !(para.length && isBlockStart(c.src[c.i] ?? ""))) para.push(c.src[c.i++] ?? "");
  return <p key={c.key()}>{lines(para.join("\n"), c.key())}</p>;
}

const BLOCKS: BlockParser[] = [fenceBlock, headingBlock, ruleBlock, quoteBlock, listBlock, tableBlock];
