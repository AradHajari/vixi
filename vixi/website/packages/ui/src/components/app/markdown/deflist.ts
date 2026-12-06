// Definition lists (`Term` newline `: definition`) as a tiny remark plugin (no extra dependency).
// Runs before remark-breaks. A paragraph whose first line is not a definition and whose later lines start with ": "
// becomes dl > (dt, dd...). Inline formatting inside terms and definitions is kept.
interface MNode { type: string; value?: string; children?: MNode[]; data?: Record<string, unknown> }

const el = (tag: string, children: MNode[]): MNode => ({ type: "deflistPart", data: { hName: tag }, children });

/** Splits the paragraph's inline children into lines (at "\n" inside text nodes). */
function toLines(kids: MNode[]): MNode[][] {
  const lines: MNode[][] = [[]];
  for (const k of kids) {
    if (k.type === "text" && k.value!.includes("\n")) {
      k.value!.split("\n").forEach((part, i) => {
        if (i > 0) lines.push([]);
        if (part) lines[lines.length - 1]!.push({ type: "text", value: part });
      });
    } else lines[lines.length - 1]!.push(k);
  }
  return lines;
}

const isDef = (line: MNode[]) => line[0]?.type === "text" && /^:[ \t]+\S/.test(line[0].value!);

export function deflistOf(p: MNode): MNode | null {
  const kids = p.children ?? [];
  const first = kids[0];
  if (!first || first.type !== "text" || !kids.some((k) => k.type === "text" && /\n:[ \t]+\S/.test(k.value!))) return null;
  const lines = toLines(kids).filter((l) => l.length);
  if (lines.length < 2 || isDef(lines[0]!) || !isDef(lines[1]!)) return null;
  const parts: MNode[] = [];
  for (const line of lines) {
    if (isDef(line)) {
      const head = { ...line[0]!, value: line[0]!.value!.replace(/^:[ \t]+/, "") };
      parts.push(el("dd", [head, ...line.slice(1)]));
    } else parts.push(el("dt", line));
  }
  return { type: "deflist", data: { hName: "dl" }, children: parts };
}

export function remarkDeflist() {
  const walk = (n: MNode) => {
    if (!n.children) return;
    n.children = n.children.map((c) => (c.type === "paragraph" ? deflistOf(c) ?? c : c));
    for (const c of n.children) walk(c);
  };
  return (tree: MNode) => walk(tree);
}
