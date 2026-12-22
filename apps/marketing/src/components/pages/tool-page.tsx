import type { CSSProperties, ReactNode } from "react";

import { cx } from "../../ui/cx";
import { Reveal, Section, SectionHeading, type SectionTone } from "../marketing";
import { DemoVideo } from "./demo-video";

/** The parts of a page that explains one of the open-source tools in depth. Styles: `styles/tool-page.css`. */

export const number = (n: number) => n.toLocaleString("en-US");

export function Part({
  id,
  title,
  lead,
  tone,
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  tone?: SectionTone;
  children: ReactNode;
}) {
  return (
    <Section id={id} tone={tone} aria-labelledby={`${id}-title`}>
      <Reveal>
        <SectionHeading align="left" title={<span id={`${id}-title`}>{title}</span>} lead={lead} />
      </Reveal>
      {children}
    </Section>
  );
}

export const Text = ({ children, className }: { children: ReactNode; className?: string }) => (
  <Reveal className={cx("feature-note vc-text", className)}>{children}</Reveal>
);

export interface SummaryRow {
  label: string;
  cells: ReadonlyArray<{ server: string; text: string; best: boolean }>;
}

/** One row per measure, with a value for each tool. */
export function summaryRow(
  servers: readonly string[],
  row: {
    label: string;
    value: (server: string) => number;
    show: (n: number) => string;
    /** Whether a larger number is the better one. */
    more?: boolean;
  },
): SummaryRow {
  const values = servers.map(row.value);
  const best = row.more ? Math.max(...values) : Math.min(...values);
  return {
    label: row.label,
    cells: values.map((v, i) => ({ server: servers[i]!, text: row.show(v), best: v === best })),
  };
}

export function SummaryTable({ names, rows }: { names: readonly string[]; rows: SummaryRow[] }) {
  return (
    <Reveal className="vc-panel vc-scroll mt-12">
      <table className="vc-table vc-results">
        <thead>
          <tr>
            <td />
            {names.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              {row.cells.map((cell) => (
                <td key={cell.server} data-best={cell.best || undefined}>
                  {cell.text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Reveal>
  );
}

export interface Film {
  file: string;
  /** A new film under an old name needs a new version, or browsers keep showing the old one. */
  version: string;
  /** See `DemoVideo`. */
  av1?: boolean;
  label: string;
  heading: string;
  body: string;
  /** Small print under the body: limits and credits. */
  note?: string;
  facts?: ReadonlyArray<readonly [value: string, what: string]>;
  width?: number;
  height?: number;
}

export function Films({ folder, films }: { folder: string; films: readonly Film[] }) {
  return (
    <div className="space-y-20 lg:space-y-28">
      {films.map((film) => (
        <figure key={film.file}>
          <DemoVideo
            folder={folder}
            file={film.file}
            version={film.version}
            av1={film.av1}
            label={film.label}
            width={film.width}
            height={film.height}
          />
          <figcaption className="mt-8 grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,1fr)_auto]">
            <div className="max-w-[640px]">
              <h3 className="text-balance font-display text-[clamp(26px,2.8vw,38px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">
                {film.heading}
              </h3>
              <p className="body-lg mt-4 text-muted">{film.body}</p>
              {film.note && (
                <p className="mt-4 text-[14px] leading-relaxed text-muted">{film.note}</p>
              )}
            </div>
            {film.facts && (
              <dl className="grid grid-cols-3 gap-4 sm:flex sm:gap-12">
                {film.facts.map(([value, what]) => (
                  <div key={what} className="flex flex-col-reverse justify-end gap-1">
                    <dt className="max-w-[14ch] text-[14px] leading-snug text-muted">{what}</dt>
                    <dd className="whitespace-nowrap font-display text-[clamp(22px,7.6vw,28px)] sm:text-[clamp(28px,3vw,40px)] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export interface Layer {
  name: string;
  file: string;
  does: string;
  why: string;
  /** How this layer talks to the next one. */
  link?: string;
}

export function Layers({ layers, why }: { layers: readonly Layer[]; why: string }) {
  return (
    <ol className="mt-12">
      {layers.map((layer) => (
        <Reveal as="li" key={layer.name}>
          <div className="vc-layer">
            <div>
              <h3 className="font-display text-[20px] font-semibold leading-tight tracking-[-0.018em] text-ink">
                {layer.name}
              </h3>
              <p className="mt-2 font-mono text-[12.5px] leading-relaxed text-muted">
                {layer.file}
              </p>
            </div>
            <p>{layer.does}</p>
            <p>
              <strong>{why}</strong> {layer.why}
            </p>
          </div>
          {layer.link && <p className="vc-link">{layer.link}</p>}
        </Reveal>
      ))}
    </ol>
  );
}

export function HardPart({
  title,
  link,
  href,
  children,
  visual,
}: {
  title: string;
  link: string;
  href: string;
  children: ReactNode;
  visual: ReactNode;
}) {
  return (
    <article className="vc-hard">
      <Reveal className="feature-note vc-text !max-w-none">
        <h3 className="text-balance font-display text-[clamp(24px,2.5vw,32px)] font-semibold leading-[1.14] tracking-[-0.026em] text-ink">
          {title}
        </h3>
        {children}
        <p className="!text-[15px]">
          <a href={href}>{link}</a>
        </p>
      </Reveal>
      <Reveal index={2} className="min-w-0">
        {visual}
      </Reveal>
    </article>
  );
}

export const Code = ({ children }: { children: ReactNode }) => (
  <pre className="vc-code" tabIndex={0}>
    <code>{children}</code>
  </pre>
);
export const Dim = ({ children }: { children: ReactNode }) => (
  <span className="vc-dim">{children}</span>
);

export function Threats({ threats }: { threats: ReadonlyArray<readonly [string, string]> }) {
  return (
    <Reveal className="vc-panel vc-scroll">
      <table className="vc-table vc-threats">
        <thead>
          <tr>
            <th scope="col">What could go wrong</th>
            <th scope="col">What stops it</th>
          </tr>
        </thead>
        <tbody>
          {threats.map(([threat, stop]) => (
            <tr key={threat}>
              <th scope="row">{threat}</th>
              <td>{stop}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Reveal>
  );
}

export function Outlines({
  outlines,
}: {
  outlines: ReadonlyArray<{ name: string; tokens: number; text: string }>;
}) {
  return (
    <div className="vc-outlines">
      {outlines.map(({ name, tokens, text }, i) => (
        <Reveal as="figure" key={name} index={i}>
          <figcaption>
            <span>{name}</span>
            <span>{number(tokens)} tokens</span>
          </figcaption>
          <pre tabIndex={0} data-ours={i === 0 || undefined}>
            <code>{text}</code>
          </pre>
        </Reveal>
      ))}
    </div>
  );
}

export function Lanes({ lanes }: { lanes: ReadonlyArray<{ name: string; calls: number }> }) {
  const most = Math.max(...lanes.map((lane) => lane.calls));
  return (
    <Reveal className="vc-panel vc-lanes">
      <div role="img" aria-label={lanes.map((l) => `${l.name}: ${l.calls} calls`).join(", ")}>
        {lanes.map((lane, i) => (
          <div key={lane.name} className="vc-lane" data-ours={i === 0 || undefined}>
            <span>{lane.name}</span>
            <span className="vc-track" style={{ "--calls": most } as CSSProperties}>
              {Array.from({ length: lane.calls }, (_, call) => (
                <span key={call}>
                  <i />
                  <b />
                </span>
              ))}
            </span>
            <span className="text-end tabular-nums">{lane.calls} calls</span>
          </div>
        ))}
      </div>
      <p className="vc-key">
        <span>
          <i /> the model decides
        </span>
        <span>
          <b /> the tool acts
        </span>
      </p>
    </Reveal>
  );
}

export function Others({ tools }: { tools: ReadonlyArray<{ name: string; use: string }> }) {
  return (
    <Part id="others" tone="mist" title="When another tool is the better choice">
      <ul className="mt-12 grid gap-4 sm:gap-5 lg:grid-cols-3">
        {tools.map((tool, i) => (
          <Reveal as="li" key={tool.name} index={i} className="lp-card p-7">
            <p className="feature-note text-[17px] leading-relaxed text-muted">
              <strong>{tool.name}</strong> {tool.use}
            </p>
          </Reveal>
        ))}
      </ul>
    </Part>
  );
}
