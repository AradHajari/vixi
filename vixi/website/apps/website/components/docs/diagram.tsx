import type { ReactNode } from "react";

/** An inline SVG figure. It scrolls inside its own box on narrow screens, so its text stays readable. */
export function Diagram({ id, title, desc, h, caption, interactive = false, children }: {
  id: string; title: string; desc: string; h: number; caption?: string; interactive?: boolean; children: ReactNode;
}) {
  return (
    <figure dir="ltr" lang="en" className="my-7">
      <div role="region" aria-label={`${title} (diagram)`} tabIndex={0} className="docs-scroll docs-figure p-4">
        <svg className="dg" viewBox={`0 0 680 ${h}`} role={interactive ? "group" : "img"} aria-labelledby={`${id}-t ${id}-d`}>
          <title id={`${id}-t`}>{title}</title>
          <desc id={`${id}-d`}>{desc}</desc>
          <defs>
            <marker id="dg-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path className="ah" d="M0 0 8 4 0 8z" /></marker>
          </defs>
          {children}
        </svg>
      </div>
      {caption && <figcaption className="mt-3 text-[14px] leading-snug text-muted">{caption}</figcaption>}
    </figure>
  );
}

/** A labelled box. k = key part, m = highlighted, z = a boundary around other boxes (label at its top left). */
export function Box({ x, y, w, h, t, s = [], tone = "", href }: {
  x: number; y: number; w: number; h: number; t: string; s?: string[]; tone?: "" | "k" | "m" | "z"; href?: string;
}) {
  if (tone === "z") return <g><rect className="b z" x={x} y={y} width={w} height={h} rx={16} /><text className="z-l" x={x + 14} y={y + 20}>{t}</text></g>;
  const top = y + h / 2 - (s.length * 17) / 2 + 5;
  const body = (
    <>
      <rect className={`b ${tone}`} x={x} y={y} width={w} height={h} rx={12} />
      <text className="t" x={x + w / 2} y={top} textAnchor="middle">{t}</text>
      {s.map((line, i) => <text key={line} className="s" x={x + w / 2} y={top + 17 * (i + 1)} textAnchor="middle">{line}</text>)}
    </>
  );
  return href ? <a href={href} aria-label={[t, ...s].join(", ")}>{body}</a> : <g>{body}</g>;
}

/** An arrow along path `d`. `both` adds a head at each end. */
export function Arrow({ d, both = false }: { d: string; both?: boolean }) {
  return <path className="a" d={d} markerEnd="url(#dg-arrow)" markerStart={both ? "url(#dg-arrow)" : undefined} />;
}

export function Label({ x, y, children, end = false, mid = false }: { x: number; y: number; children: string; end?: boolean; mid?: boolean }) {
  return <text className="s" x={x} y={y} textAnchor={mid ? "middle" : end ? "end" : "start"}>{children}</text>;
}
