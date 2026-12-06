"use client";
// The catalogue's nodes (vixi-ui/1) inside a card, built only from the system's primitives (docs/design/SYSTEM.md):
// .btn, .input, .seg, .badge, .tile, .chip, 44 px rows, 12 between nodes. Nothing scrolls inside a card; long content
// (a full table, a diff, all of a code block, a photo) opens in a sheet. Form fields: fields.tsx. Newer nodes: rich.tsx.
import { Fragment, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { UiAction, UiCompareOption, UiNode, UiStepStatus } from "@hermes/protocol";
import { useT } from "../../../i18n/provider";
import { Modal, Spinner, cx } from "../../../ui";
import { CompactVisual, GraphBlock } from "../../../learn/graph";
import { useFileUrl } from "../../files-ui";
import { Markdown } from "../../markdown";
import { ToolGlyph, UiGlyph } from "../tool-icons";
import { useCard } from "./card-context";
import { CommitGraph } from "./commit-graph";
import { DiffRow } from "./diff";
import { Form } from "./fields";
import { HoldToApprove } from "./hold";
import { DrawnCheck } from "./icons";
import { nodeSig, useCrossfade } from "./motion";
import {
  Accordion, AvatarList, Callout, CalendarSlots, Checklist, CodeBlock, Columns, Gallery, LinkRow, Media, Meter, PriceBreakdown, Quote, Stat,
  StepsGuide, Tabs, TileGrid,
} from "./rich";

/** A list of nodes. Consecutive rows (and diff file rows) join into one grouped list; every node crossfades when a
 *  patch changes it. */
export function Nodes({ nodes }: { nodes: UiNode[] }) {
  const out: ReactNode[] = [];
  let rows: Extract<UiNode, { type: "row" | "diff" }>[] = [];
  const flush = (k: string) => {
    if (!rows.length) return;
    out.push(
      <div key={`rows${k}`} className="lc-rows" role="list">
        {rows.map((r, i) => <Shell key={r.id ?? i} n={r} role="listitem">{r.type === "row" ? <Row n={r} /> : <DiffRow n={r} />}</Shell>)}
      </div>,
    );
    rows = [];
  };
  nodes.forEach((n, i) => {
    if (n.type === "row" || n.type === "diff") { rows.push(n); return; }
    flush(String(i));
    out.push(<Shell key={n.id ?? `n${i}`} n={n}><Node n={n} /></Shell>);
  });
  flush("end");
  return <>{out}</>;
}

/** One node's box: carries its type and id for tests, and crossfades when its own content changes. */
function Shell({ n, role, children }: { n: UiNode; role?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useCrossfade(ref, nodeSig(n));
  return <div ref={ref} className="lc-node" role={role} data-node={n.type} data-node-id={n.id}>{children}</div>;
}

function Node({ n }: { n: UiNode }) {
  switch (n.type) {
    case "section": return <Section title={n.title}><Nodes nodes={n.children} /></Section>;
    case "divider": return <hr className="divider" />;
    case "text": return <Markdown text={n.md} className="lc-md" />;
    case "keyvalue": return (
      <dl className="lc-kv">{n.items.map((it, i) => <Fragment key={i}><dt>{it.k}</dt><dd>{it.v}</dd></Fragment>)}</dl>
    );
    case "list": return <List items={n.items} ordered={!!n.ordered} />;
    case "table": return <Table columns={n.columns} rows={n.rows} />;
    case "image": return <Img src={n.src} alt={n.alt} className="lc-img" />;
    case "graph": return <div className="lc-graph"><CompactVisual.Provider value><GraphBlock body={JSON.stringify(n.graph)} complete /></CompactVisual.Provider></div>;
    case "progress": return <Progress steps={n.steps} />;
    case "timeline": return (
      <ol className="lc-timeline">
        {n.items.map((it, i) => (
          <li key={i}>
            <span className="lc-tl-time">{it.time}</span><span className="lc-tl-dot" aria-hidden />
            <span className="min-w-0"><span className="lc-item-title">{it.title}</span>{it.detail && <span className="lc-item-detail">{it.detail}</span>}</span>
          </li>
        ))}
      </ol>
    );
    case "choice": return <Choice n={n} />;
    case "compare": return <Compare n={n} />;
    case "form": return <Form fields={n.fields} />;
    case "buttons": return <Actions actions={n.actions} />;
    case "diff": return <DiffRow n={n} />;
    case "commit_graph": return <CommitGraph branches={n.branches} commits={n.commits} />;
    case "stat": return <Stat n={n} />;
    case "meter": return <Meter n={n} />;
    case "price_breakdown": return <PriceBreakdown n={n} />;
    case "tabs": return <Tabs n={n} />;
    case "accordion": return <Accordion n={n} />;
    case "columns": return <Columns n={n} />;
    case "grid": return <TileGrid n={n} />;
    case "callout": return <Callout n={n} />;
    case "quote": return <Quote n={n} />;
    case "code": return <CodeBlock n={n} />;
    case "link": return <LinkRow n={n} />;
    case "gallery": return <Gallery n={n} />;
    case "media": return <Media n={n} />;
    case "avatar_list": return <AvatarList n={n} />;
    case "steps_guide": return <StepsGuide n={n} />;
    case "checklist": return <Checklist n={n} />;
    case "calendar_slots": return <CalendarSlots n={n} />;
    default: return null;
  }
}

function Section({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="lc-section" aria-labelledby={title ? id : undefined}>
      {title && <h3 id={id} className="lc-kicker">{title}</h3>}
      {children}
    </section>
  );
}

function Row({ n }: { n: Extract<UiNode, { type: "row" }> }) {
  const c = useCard();
  const inner = (
    <>
      {n.icon && <span className="tile tile-sm" aria-hidden><ToolGlyph name={n.icon} className="size-3.5" /></span>}
      <span className="min-w-0 flex-1">
        <span className="lc-item-title truncate">{n.title}</span>
        {n.detail && <span className="lc-item-detail">{n.detail}</span>}
      </span>
      {n.value && <span className="lc-row-value">{n.value}</span>}
      {n.action && <UiGlyph name="chevron" className="size-4 shrink-0 lc-faint" strokeWidth={2} />}
    </>
  );
  if (!n.action) return <div className="lc-row">{inner}</div>;
  return <button type="button" className="lc-row lc-row-btn" disabled={!c.canAct} onClick={() => c.act(n.action!)}>{inner}</button>;
}

const LIST_SHOWN = 6;
function List({ items, ordered }: { items: string[]; ordered: boolean }) {
  const t = useT("app.chat.live");
  const [all, setAll] = useState(false);
  const L = ordered ? "ol" : "ul";
  return (
    <div>
      <L className="lc-list" data-ordered={ordered || undefined}>{items.slice(0, LIST_SHOWN).map((it, i) => <li key={i}>{it}</li>)}</L>
      {items.length > LIST_SHOWN && (
        <>
          <div className="vx-collapse" data-open={all} inert={!all || undefined}>
            <div><L className="lc-list lc-list-rest" data-ordered={ordered || undefined} start={LIST_SHOWN + 1}>{items.slice(LIST_SHOWN).map((it, i) => <li key={i}>{it}</li>)}</L></div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm lc-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("showLess") : t("showMore", { count: items.length - LIST_SHOWN })}</button>
        </>
      )}
    </div>
  );
}

const TABLE_ROWS = 5;
function Table({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const [open, setOpen] = useState(false);
  const grid = (rs: string[][], full: boolean) => (
    <table className={cx("lc-table", full && "lc-table-full")}>
      <thead><tr>{columns.map((h, i) => <th key={i} data-c={i} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rs.map((r, i) => <tr key={i}>{r.map((cell, j) => <td key={j} data-c={j} title={full ? undefined : cell}>{cell}</td>)}</tr>)}</tbody>
    </table>
  );
  // In the card: the first rows (and, on a narrow column, the first 3 columns); everything else opens in the sheet.
  const more = rows.length > TABLE_ROWS || columns.length > 3;
  return (
    <div>
      {grid(rows.slice(0, TABLE_ROWS), false)}
      {more && <button type="button" className="btn btn-ghost btn-sm lc-more" data-wide={columns.length > 3 && rows.length <= TABLE_ROWS || undefined} aria-haspopup="dialog" onClick={() => setOpen(true)}>{t("openTable", { count: rows.length })}</button>}
      <Modal open={open} onClose={() => setOpen(false)} title={c.spec.title} size="xl">
        <div className="overflow-x-auto">{grid(rows, true)}</div>
      </Modal>
    </div>
  );
}

/** Resolves a card URL for the browser: an https: URL as is, a vixi-file ref through the files store (only then is
 *  the store asked, so cards without files also render outside the app shell: tests, the static gallery). */
export function Src({ src, children }: { src: string | undefined; children: (url: string | null, loading: boolean) => ReactNode }) {
  if (src?.startsWith("vixi-file:")) return <FileSrc file={src.slice("vixi-file:".length)}>{children}</FileSrc>;
  return <>{children(src?.startsWith("https:") ? src : null, false)}</>;
}
function FileSrc({ file, children }: { file: string; children: (url: string | null, loading: boolean) => ReactNode }) {
  const r = useFileUrl(file);
  return <>{children(r.url ?? null, !!r.loading)}</>;
}

/** An image by https: URL or vixi-file ref; a quiet placeholder while it loads or when it cannot. */
export function Img({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [bad, setBad] = useState(false);
  return (
    <Src src={src}>
      {(url, loading) => !url || bad
        ? <div className={cx(className, "lc-img-empty")} role="img" aria-label={alt}>{!bad && loading ? <Spinner className="size-4" /> : <ToolGlyph name="image" className="size-5" />}</div>
        // eslint-disable-next-line @next/next/no-img-element
        : <img className={className} src={url} alt={alt} referrerPolicy="no-referrer" loading="lazy" decoding="async" draggable={false} onError={() => setBad(true)} />}
    </Src>
  );
}

function Progress({ steps }: { steps: Extract<UiNode, { type: "progress" }>["steps"] }) {
  const t = useT("app.chat.live");
  const counted = steps.filter((s) => s.status !== "skipped");
  const done = counted.filter((s) => s.status === "done").length;
  const pct = counted.length ? done / counted.length : 0;
  return (
    <div className="lc-progress" data-testid="live-progress">
      <div className="lc-progress-head">
        <span className="tabular-nums" aria-live="polite">{t("progress", { done, total: counted.length })}</span>
        <div className="lc-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}><span style={{ transform: `scaleX(${pct})` }} /></div>
      </div>
      <ol className="lc-steps">
        {steps.map((s, i) => (
          <li key={s.id ?? i} className="lc-step" data-status={s.status}>
            <StepMark status={s.status} />
            <span className="min-w-0">
              <span className={cx("lc-step-text", s.status === "running" && "vx-sheen")}>{s.label}</span>
              <span className="sr-only"> · {t(`step.${s.status}`)}</span>
              {s.detail && <span className="lc-item-detail">{s.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One mark for every step state: hollow (pending), a turning ring (running), a drawn check (done), x (failed), dash (skipped). */
function StepMark({ status }: { status: UiStepStatus }) {
  return (
    <span className="lc-step-mark" data-status={status} aria-hidden>
      {status === "done" ? <DrawnCheck className="size-3" />
        : status === "failed" ? <UiGlyph name="x" className="size-3" strokeWidth={2.6} />
        : status === "running" ? <span className="spinner size-3.5" />
        : status === "skipped" ? <i className="lc-step-dash" /> : null}
    </span>
  );
}

/** The system's segmented control (.seg) as a radio group; no thumb until something is picked. */
export function Seg({ options, value, onPick, disabled, labelledBy, label, className, testid, kind = "radio", idBase }: {
  options: { id: string; label: string; title?: string }[]; value: string | undefined; onPick: (id: string) => void; disabled?: boolean;
  labelledBy?: string; label?: string; className?: string; testid?: string;
  /** "tabs": the options are tabs of the panel `${idBase}-p`. */
  kind?: "radio" | "tabs"; idBase?: string;
}) {
  const i = options.findIndex((o) => o.id === value);
  const tabs = kind === "tabs";
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d || disabled) return;
    e.preventDefault();
    const next = options[(Math.max(0, i) + d + options.length) % options.length]!;
    onPick(next.id);
    (e.currentTarget.querySelector(`[data-opt="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className={cx("seg lc-seg", className)} role={tabs ? "tablist" : "radiogroup"} aria-labelledby={labelledBy} aria-label={label} data-none={i < 0 || undefined}
      style={{ "--n": options.length, "--i": Math.max(0, i), "--ix": Math.max(0, i) % 2, "--iy": Math.floor(Math.max(0, i) / 2) } as CSSProperties} onKeyDown={key}>
      <span className="seg-thumb" aria-hidden />
      {options.map((o, j) => (
        <button key={o.id} type="button" role={tabs ? "tab" : "radio"} className="seg-opt" data-testid={testid} data-opt={o.id} data-choice={o.id} tabIndex={i === j || (i < 0 && j === 0) ? 0 : -1}
          {...(tabs ? { "aria-selected": i === j, id: idBase ? `${idBase}-${o.id}` : undefined, "aria-controls": idBase ? `${idBase}-p` : undefined } : { "aria-checked": i === j })}
          disabled={disabled} title={o.title} onClick={() => onPick(o.id)}><span className="truncate">{o.label}</span></button>
      ))}
    </div>
  );
}

function Choice({ n }: { n: Extract<UiNode, { type: "choice" }> }) {
  const c = useCard();
  const id = useId();
  const v = c.values[n.id];
  const picked = new Set(Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)]);
  const sends = !!n.action && !n.multi;
  const pick = (o: string) => {
    if (n.multi) {
      const next = new Set(picked);
      if (next.has(o)) next.delete(o); else next.add(o);
      c.setValue(n.id, n.options.map((x) => x.id).filter((x) => next.has(x)));
      return;
    }
    c.setValue(n.id, o);
    if (sends) c.act(n.action!, { [n.id]: o });
  };
  const off = !c.editable || (sends && !c.canAct);
  const label = n.label && <p id={id} className="label">{n.label}</p>;
  // A segmented control for up to 3 short single options; rows with a radio or a box otherwise.
  if (!n.multi && n.options.length <= 3 && n.options.every((o) => o.label.length <= 18 && !o.detail)) {
    return (
      <div>
        {label}
        <Seg options={n.options} value={[...picked][0]} onPick={pick} disabled={off} labelledBy={n.label ? id : undefined} label={n.label ? undefined : c.spec.title} testid="live-choice-option" />
      </div>
    );
  }
  return (
    <div>
      {label}
      <div className="lc-rows" role={n.multi ? "group" : "radiogroup"} aria-labelledby={n.label ? id : undefined} aria-label={n.label ? undefined : c.spec.title}>
        {n.options.map((o) => (
          <button key={o.id} type="button" role={n.multi ? "checkbox" : "radio"} aria-checked={picked.has(o.id)} disabled={off} className="lc-row lc-row-btn" data-testid="live-choice-option" onClick={() => pick(o.id)}>
            <Tick on={picked.has(o.id)} round={!n.multi} />
            <span className="min-w-0 flex-1">
              <span className="lc-item-title">{o.label}</span>
              {o.detail && <span className="lc-item-detail">{o.detail}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A radio dot or a checkbox, drawn (the control itself is the row). */
export function Tick({ on, round }: { on: boolean; round?: boolean }) {
  return <span className="lc-tick" data-on={on || undefined} data-round={round || undefined} aria-hidden>{on && (round ? <i /> : <DrawnCheck className="size-3" />)}</span>;
}

function Compare({ n }: { n: Extract<UiNode, { type: "compare" }> }) {
  const c = useCard();
  const chosen = c.values[n.id];
  return (
    <div className="lc-compare" data-n={n.options.length} data-media={n.options.some((o) => o.image) || undefined}>
      {n.options.map((o) => <CompareTile key={o.id} o={o} media={n.options.some((x) => x.image)} chosen={chosen === o.id} dim={chosen !== undefined && chosen !== o.id} onPick={() => { c.setValue(n.id, o.id); c.act(n.action, { [n.id]: o.id }); }} />)}
    </div>
  );
}

function CompareTile({ o, media, chosen, dim, onPick }: { o: UiCompareOption; media: boolean; chosen: boolean; dim: boolean; onPick: () => void }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const tid = useId();
  const waiting = c.waiting && chosen;
  return (
    <article className="lc-option" data-testid="live-compare-option" data-rec={o.recommended || undefined} data-chosen={chosen || undefined} data-dim={dim || undefined} aria-labelledby={tid}>
      {media && (o.image ? <Img src={o.image} alt="" className="lc-option-img" /> : <div className="lc-option-img" aria-hidden />)}
      {/* Every tile keeps the same rows (badge, title, subtitle, price, points, button), so tiles line up. */}
      <div className="lc-option-badge">
        {chosen ? <span className="badge badge-success vx-pop"><DrawnCheck className="size-3" />{t("chosen")}</span>
          : o.recommended ? <span className="badge badge-accent">{t("recommended")}</span> : null}
      </div>
      <h4 id={tid} className="lc-option-title">{o.title}</h4>
      <p className="lc-option-sub">{o.subtitle}</p>
      <p className="lc-option-price">{o.price}</p>
      <ul className="lc-points">{o.points?.map((p, i) => <li key={i}>{p}</li>)}</ul>
      <div className="lc-option-foot">
        {c.editable && (
          <button type="button" className={cx("btn flex-1", o.recommended ? "btn-primary" : "btn-secondary")} disabled={!c.canAct} onClick={onPick} aria-label={`${t("choose")}: ${o.title}`}>
            {waiting && <Spinner className="size-3.5" label={t("waiting")} />}{t("choose")}
          </button>
        )}
        {o.url && (
          <a className="icon-btn" href={o.url} target="_blank" rel="noopener noreferrer" aria-label={`${t("view")}: ${o.title}`} title={`${t("view")}: ${o.title}`}>
            <UiGlyph name="external" />
          </a>
        )}
      </div>
    </article>
  );
}

/**
 * A row of actions. Right side: quiet actions, then the one primary. A destructive action sits apart on the left and
 * needs a hold; so does any action with `hold`. The consent line above says exactly what a hold agrees to.
 */
function ActionRow({ actions, note }: { actions: UiAction[]; note?: string }) {
  const t = useT("app.chat.live");
  const c = useCard();
  const id = useId();
  const consent = actions.find((a) => a.hold && a.consent && !a.disabled)?.consent;
  const order = [...actions.filter((a) => a.style === "destructive"), ...actions.filter((a) => a.style !== "primary" && a.style !== "destructive"), ...actions.filter((a) => a.style === "primary")];
  const hasPrimary = actions.some((a) => a.style === "primary");
  return (
    <>
      {(consent || note) && (
        <p className="lc-foot-note" data-tone={note ? "danger" : undefined} role={note ? "alert" : undefined}>
          {note ?? <><span className="lc-foot-note-k">{t("holdHint")}</span> {consent}</>}
          {consent && <span id={`${id}-c`} hidden>{consent}</span>}
        </p>
      )}
      <div className="lc-actions">
        {order.map((a) => {
          const busy = c.waiting && c.sent === a.id;
          const off = !c.canAct || !!a.disabled;
          if (a.hold) return (
            <HoldToApprove key={a.id} actionId={a.id} label={a.label} tone={a.style === "destructive" ? "danger" : "primary"} describedBy={a.consent ? `${id}-c` : undefined}
              disabled={off} busy={busy} onConfirm={() => c.act(a.id)} className={a.style === "destructive" ? "lc-apart" : undefined} />
          );
          return (
            <button key={a.id} type="button" data-testid="live-action" data-action-id={a.id} disabled={off} aria-busy={busy || undefined} onClick={() => c.act(a.id)}
              className={cx("btn", a.style === "primary" ? "btn-primary" : hasPrimary ? "btn-ghost" : "btn-secondary")}>
              {busy && <Spinner className="size-3.5" label={t("waiting")} />}{a.label}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** A buttons node inside the body. */
export function Actions({ actions }: { actions: UiAction[] }) {
  const c = useCard();
  if (!c.editable || !actions.length) return null;
  return <div className="lc-inline-actions"><ActionRow actions={actions} /></div>;
}

/** The card's footer. It folds away when the card is final (the result line in the header takes over). */
export function Footer({ actions, note }: { actions: UiAction[]; note?: string }) {
  const c = useCard();
  const open = c.editable && actions.length > 0;
  // Keep the last actions while the footer folds, so it does not empty before it has closed.
  const last = useRef<UiAction[] | null>(null);
  if (open) last.current = actions;
  if (!last.current) return null;
  return (
    <div className="vx-collapse" data-open={open} inert={!open || undefined}>
      <div><footer className="lc-foot" data-testid="live-footer"><ActionRow actions={last.current} note={note} /></footer></div>
    </div>
  );
}
