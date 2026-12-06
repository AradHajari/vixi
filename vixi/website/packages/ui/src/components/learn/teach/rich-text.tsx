"use client";
import { memo, type ReactNode } from "react";
import { cx } from "../../ui";
import { parseBlocks, parseInline, type Inline, type MathNode } from "./rich-text-parse";

function MathNodes({ nodes }: { nodes: MathNode[] }): ReactNode {
  return nodes.map((n, i) => {
    if (n.k === "t") return <span key={i}>{n.v}</span>;
    if (n.k === "sup") return <sup key={i} className="text-[0.72em]"><MathNodes nodes={n.c} /></sup>;
    if (n.k === "sub") return <sub key={i} className="text-[0.72em]"><MathNodes nodes={n.c} /></sub>;
    if (n.k === "sqrt") return <span key={i} className="whitespace-nowrap">√<span className="border-t border-current px-[1px]"><MathNodes nodes={n.c} /></span></span>;
    if (n.k !== "frac") return null;
    return (
      <span key={i} className="mx-[0.15em] inline-flex flex-col items-center align-middle text-[0.86em] leading-tight">
        <span className="px-[0.2em]"><MathNodes nodes={n.n} /></span>
        <span className="w-full border-t border-current px-[0.2em]"><MathNodes nodes={n.d} /></span>
      </span>
    );
  });
}

function Inlines({ items }: { items: Inline[] }): ReactNode {
  return items.map((x, i) => {
    if (x.k === "text") return <span key={i} className="whitespace-pre-line">{x.v}</span>;
    if (x.k === "code") return <code key={i} className="rounded-md bg-[var(--hover)] px-1 font-mono text-[0.88em]">{x.v}</code>;
    if (x.k === "bold") return <strong key={i} className="font-semibold"><Inlines items={x.c} /></strong>;
    if (x.k === "em") return <em key={i}><Inlines items={x.c} /></em>;
    if (x.k !== "math") return null;
    return (
      <span key={i} className={cx("font-serif italic tracking-[0.01em]", x.display && "my-1 block text-center text-[1.08em]")} data-math>
        <MathNodes nodes={x.c} />
      </span>
    );
  });
}

/** Prompt / feedback text with math (see rich-text-parse.ts for the supported subset). */
export const RichText = memo(function RichText({ text, className, inline = false }: { text: string; className?: string; inline?: boolean }) {
  if (inline) return <span className={className}><Inlines items={parseInline(text)} /></span>;
  const blocks = parseBlocks(text);
  return (
    <div className={cx("space-y-2 leading-relaxed", className)}>
      {blocks.map((b, i) => b.k === "p" ? <p key={i}><Inlines items={b.c} /></p>
        : b.k === "ul" ? <ul key={i} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}><Inlines items={it} /></li>)}</ul>
        : <p key={i} className="text-center font-serif text-[1.08em] italic" data-math><MathNodes nodes={b.c} /></p>)}
    </div>
  );
});
