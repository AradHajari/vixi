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
    if (m[1] !== undefined) {
      out.push(<code key={key()}>{m[2]}</code>);
    } else if (m[4] !== undefined) {
      const href = safeHref(m[4]);
      const label = `Image${m[3] ? `: ${m[3]}` : ""}`;
      out.push(
        href ? (
          <a key={key()} href={href} rel="nofollow noopener noreferrer" target="_blank">
            {label}
          </a>
        ) : (
          <span key={key()}>[{label}]</span>
        ),
      );
    } else if (m[6] !== undefined) {
      const href = safeHref(m[6]);
      const inner = renderInline(m[5] ?? "", key());
      out.push(
        href ? (
          <a key={key()} href={href} rel="nofollow noopener noreferrer" target="_blank">
            {inner}
          </a>
        ) : (
          <span key={key()}>{inner}</span>
        ),
      );
    } else if (m[7] !== undefined || m[8] !== undefined) {
      out.push(<strong key={key()}>{renderInline(m[7] ?? m[8] ?? "", key())}</strong>);
    } else if (m[9] !== undefined) {
      out.push(<del key={key()}>{renderInline(m[9], key())}</del>);
    } else if (m[10] !== undefined || m[11] !== undefined) {
      out.push(<em key={key()}>{renderInline(m[10] ?? m[11] ?? "", key())}</em>);
    } else if (m[12] !== undefined) {
      out.push(
        <a key={key()} href={m[12]} rel="nofollow noopener noreferrer" target="_blank">
          {m[12]}
        </a>,
      );
    }
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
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

function renderBlocks(src: string[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  let n = 0;
  const key = () => `${keyPrefix}${n++}`;
  while (i < src.length) {
    const line = src[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = fence[1] ?? "```";
      const body: string[] = [];
      i++;
      while (i < src.length && !(src[i] ?? "").trim().startsWith(close)) body.push(src[i++] ?? "");
      i++;
      out.push(
        <pre key={key()} data-lang={fence[2] || undefined}>
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, (heading[1] ?? "#").length);
      const Tag = `h${level}` as "h1";
      out.push(<Tag key={key()}>{renderInline(heading[2] ?? "", key())}</Tag>);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={key()} />);
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < src.length && QUOTE.test(src[i] ?? "")) body.push((src[i++] ?? "").replace(QUOTE, ""));
      out.push(<blockquote key={key()}>{renderBlocks(body, key())}</blockquote>);
      continue;
    }
    const ordered = ORDERED.exec(line);
    if (BULLET.test(line) || ordered) {
      const re = ordered ? ORDERED : BULLET;
      const items: string[][] = [];
      while (i < src.length) {
        const cur = src[i] ?? "";
        const m = re.exec(cur);
        if (m) {
          items.push([ordered ? (m[3] ?? "") : (m[2] ?? "")]);
          i++;
        } else if (cur.trim() && /^\s+/.test(cur) && items.length) {
          items.at(-1)?.push(cur.trim());
          i++;
        } else break;
      }
      const children = items.map((item) => <li key={key()}>{lines(item.join("\n"), key())}</li>);
      const start = ordered ? Number(ordered[2]) : 1;
      out.push(
        ordered ? (
          <ol key={key()} start={start !== 1 ? start : undefined}>
            {children}
          </ol>
        ) : (
          <ul key={key()}>{children}</ul>
        ),
      );
      continue;
    }
    if (line.includes("|") && TABLE_SEP.test(src[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < src.length && (src[i] ?? "").includes("|") && (src[i] ?? "").trim()) rows.push(cells(src[i++] ?? ""));
      out.push(
        <div key={key()} className="md-table">
          <table>
            <thead>
              <tr>
                {head.map((c) => (
                  <th key={key()}>{renderInline(c, key())}</th>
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
        </div>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < src.length && (src[i] ?? "").trim() && !(para.length && isBlockStart(src[i] ?? ""))) para.push(src[i++] ?? "");
    out.push(<p key={key()}>{lines(para.join("\n"), key())}</p>);
  }
  return out;
}
