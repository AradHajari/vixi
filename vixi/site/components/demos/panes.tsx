"use client";
import { Icon } from "@/components/marketing/icons";
import { cx } from "@/lib/cx";
import { Check } from "./chat";
import type { DemoUi, Pane, RowItem, Tone } from "./types";
import type { Timeline } from "./timeline";

const HUES = [
  "linear-gradient(140deg,#b3a6ff,#7b6cf2)",
  "linear-gradient(140deg,#8ff0c6,#2fbf88)",
  "linear-gradient(140deg,#ffc6a3,#f78f62)",
  "linear-gradient(140deg,#8fdcff,#4aa8f0)",
  "linear-gradient(140deg,#ffb3c8,#f0708f)",
  "linear-gradient(140deg,#5a5a68,#24242e)",
];
const hue = (s: string) => HUES[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];

export function Avatar({ name, size = 26 }: { name: string; size?: number }) {
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.4, background: hue(name) }}>
      {name.slice(0, 1)}
    </span>
  );
}

const TONES: Record<Tone, string> = {
  plain: "bg-(--d-mist) text-(--d-muted) ring-1 ring-(--d-line)",
  iris: "bg-(--d-iris-soft) text-(--d-iris-text)",
  success: "bg-(--d-success-soft) text-(--d-success-text)",
  warn: "bg-[color-mix(in_oklab,#f5a524_16%,transparent)] text-[#7a4f00] dark:text-[#f5b84a]",
};

export function Tag({ children, tone = "plain", className }: { children: React.ReactNode; tone?: Tone; className?: string }) {
  return <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-medium leading-[18px]", TONES[tone], className)}>{tone === "success" && <Check className="size-3" />}{children}</span>;
}

function Header({ pane, extra }: { pane: Pane; extra?: React.ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-line) px-4">
      <span className="inline-flex size-6 items-center justify-center rounded-[7px] text-ink ring-1 ring-(--d-line)"><Icon name={pane.icon} className="size-3.5" /></span>
      <p className="min-w-0 flex-1 truncate text-[13.5px]"><span className="font-semibold text-ink">{pane.title}</span>{pane.sub && <span className="text-(--d-muted)"> · {pane.sub}</span>}</p>
      {extra}
      {pane.meta && <span className="shrink-0 text-[12.5px] text-(--d-muted)">{pane.meta}</span>}
    </div>
  );
}

function Row({ item, show, approved }: { item: RowItem; show: boolean; approved: boolean }) {
  if (!show) return null;
  const tagOn = !item.after || approved;
  if (item.notice) {
    return (
      <li className="dm-rise mx-3 mt-2 flex items-center gap-3 rounded-[12px] bg-(--d-mist) px-3 py-2.5 text-[13px]">
        {item.icon && <Icon name={item.icon} className="size-4 text-(--d-iris-text)" />}
        <span className="min-w-0 flex-1 truncate text-ink">{item.title}</span>
        {item.action && <span className="shrink-0 text-(--d-muted)">{item.action}</span>}
        {item.tag && <Tag tone={item.tagTone ?? "iris"}>{item.tag}</Tag>}
      </li>
    );
  }
  return (
    <li className={cx("dm-rise flex items-center gap-3 border-b border-(--d-line) px-4 py-3 dm-t", item.picked && "bg-(--d-iris-soft)")}>
      {item.avatar ? <Avatar name={item.avatar} size={30} /> : item.icon ? (
        <span className="inline-flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-(--d-mist) text-ink"><Icon name={item.icon} className="size-4" /></span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium text-ink">{item.title}</p>
        {item.sub && <p className="truncate text-[12.5px] text-(--d-muted)">{item.sub}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {item.right && <span className="text-[13px] tabular-nums text-ink">{item.right}</span>}
        {item.tag && tagOn && <Tag tone={item.tagTone ?? "plain"} className="dm-fade">{item.tag}</Tag>}
      </div>
    </li>
  );
}

export function PaneView({ pane, t, tl, ui }: { pane: Pane; t: number; tl: Timeline; ui: DemoUi }) {
  const approved = t >= tl.approve;
  const show = (k: number, after?: boolean) => (after ? approved : t >= tl.item(k));

  if (pane.kind === "rows") {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-(--d-paper)">
        <Header pane={pane} />
        <ul className="min-h-0 flex-1 overflow-hidden">
          {pane.items.map((it, k) => <Row key={it.title} item={it} show={show(k, it.after && !it.tag)} approved={approved} />)}
        </ul>
        {pane.footer && (!pane.footer.after || approved) && (
          <div className="dm-fade flex h-11 shrink-0 items-center justify-between gap-3 border-t border-(--d-line) px-4 text-[13px]">
            <span className="text-(--d-muted)">{pane.footer.label}{pane.footer.note && <> · <span className="text-(--d-success-text)">{pane.footer.note}</span></>}</span>
            {pane.footer.value && <span className="font-semibold tabular-nums text-ink">{pane.footer.value}</span>}
          </div>
        )}
      </div>
    );
  }

  if (pane.kind === "cards") {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-(--d-paper)">
        <Header pane={pane} />
        <ul className="grid min-h-0 flex-1 content-start gap-2 overflow-hidden p-3">
          {pane.items.map((it, k) => show(k) && (
            <li key={it.label} className="dm-rise dm-sel flex items-center gap-3 rounded-[12px] bg-(--d-paper) px-3 py-2">
              <Icon name="brain" className="size-4 text-(--d-iris-text)" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11.5px] text-(--d-muted)">{it.label}</p>
                <p className="truncate text-[14px] font-medium text-ink">{it.value}</p>
              </div>
              <span className="flex gap-2 text-(--d-muted)"><Icon name="pencil" className="size-3.5" label={ui.edit} /><Icon name="trash" className="size-3.5" label={ui.remove} /></span>
            </li>
          ))}
        </ul>
        <p className="flex shrink-0 items-center gap-1.5 px-4 pb-3 text-[11.5px] text-(--d-muted)"><Icon name="eye" className="size-3.5" />{pane.note}</p>
      </div>
    );
  }

  if (pane.kind === "thread") {
    const visible = pane.messages.filter((m, k) => show(k, m.after));
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-(--d-paper)">
        <Header pane={pane} />
        <ul className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-hidden px-4 pb-3 [&>*]:shrink-0">
          {visible.map((m) => (
            <li key={m.name + m.time} className="dm-rise flex gap-3">
              <Avatar name={m.name} size={30} />
              <div className="min-w-0">
                <p className="text-[12.5px] text-(--d-muted)"><span className="font-semibold text-ink">{m.name}</span>{m.you && <span className="ms-1.5 rounded bg-(--d-mist) px-1 text-[11px]">{pane.sentBy}</span>} {m.time}</p>
                <p className="text-[14px] leading-[20px] text-ink">{m.text}</p>
              </div>
            </li>
          ))}
        </ul>
        <div className="mx-3 mb-3 flex h-10 shrink-0 items-center rounded-[12px] px-3 text-[13px] text-(--d-muted) ring-1 ring-(--d-line)">{pane.composer}</div>
      </div>
    );
  }

  if (pane.kind === "calendar") {
    const rows = pane.hours.length;
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-(--d-paper)">
        <Header pane={pane} />
        <div className="grid shrink-0 grid-cols-[28px_repeat(5,minmax(0,1fr))] border-b border-(--d-line) text-center text-[12px] text-(--d-muted)">
          <span />
          {pane.days.map((d) => <span key={d} className="py-1.5">{d}</span>)}
        </div>
        <div className="relative grid min-h-0 flex-1 grid-cols-[28px_repeat(5,minmax(0,1fr))]" style={{ gridTemplateRows: `repeat(${rows}, minmax(0,1fr))` }}>
          {pane.hours.map((h, r) => (
            <span key={h} className="border-t border-(--d-line) pe-1 text-end text-[10.5px] text-(--d-muted)" style={{ gridColumn: 1, gridRow: r + 1 }}>{h}</span>
          ))}
          {pane.hours.map((h, r) => (
            <span key={`l${h}`} aria-hidden className="border-t border-s border-(--d-line)" style={{ gridColumn: "2 / -1", gridRow: r + 1 }} />
          ))}
          {pane.events.map((e, k) => {
            const on = e.isNew ? approved : true;
            if (!on) return null;
            return (
              <div key={e.title} className={cx("m-[3px] overflow-hidden rounded-[8px] px-1.5 py-1 text-[11.5px] leading-[14px]", e.isNew ? "dm-rise bg-ink text-paper shadow-[0_10px_30px_-8px_rgb(91_79_245/0.45)]" : "bg-(--d-mist) text-ink ring-1 ring-(--d-line)", !e.isNew && t < tl.item(k) && "opacity-60")}
                style={{ gridColumn: e.day + 2, gridRow: `${e.start + 1} / ${e.end + 1}` }}>
                <p className="truncate font-medium">{e.title}</p>
                {e.sub && <p className="truncate opacity-75">{e.sub}</p>}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (pane.kind === "terminal") {
    return (
      <div className="dm-term flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-(--d-term-line) px-4">
          <span className="inline-flex size-6 items-center justify-center rounded-[7px] bg-white/10 text-white"><Icon name={pane.icon} className="size-3.5" /></span>
          <p className="min-w-0 flex-1 truncate text-[13px]"><span className="font-semibold text-white">{pane.title}</span>{pane.sub && <span className="text-white/55"> · {pane.sub}</span>}</p>
          {pane.badge && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] text-white/70">{pane.badge}</span>}
        </div>
        <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-4 py-3 font-mono text-[12.5px] leading-[21px] @3xl:justify-start">
          {pane.follow && <p className="mb-2 shrink-0 truncate rounded-[10px] border border-(--d-term-line) px-3 py-1.5 font-sans text-[12.5px] text-white/80">› {pane.follow}</p>}
          {pane.lines.map((l, k) => show(k) && (
            <p key={k} className={cx("dm-fade shrink-0 truncate", l.k === "tool" && "text-white", l.k === "out" && "ps-4 text-white/45", l.k === "ok" && "ps-4 text-[#5fe3b0]", l.k === "link" && "ps-4 text-[#7cc8ff]", l.k === "say" && "font-sans text-white/85")}>
              {l.k === "tool" && <span className="me-2 text-[#5fe3b0]">●</span>}
              {l.k === "say" && <span className="me-2 text-white/60">●</span>}
              {(l.k === "out" || l.k === "link") && <span className="me-1.5 text-white/30">⎿</span>}
              {l.text}
            </p>
          ))}
        </div>
        {pane.pr && approved && (
          <div className="dm-rise m-3 mt-0 rounded-[16px] bg-(--d-paper) p-3.5 text-ink">
            <p className="flex items-center gap-2 text-[13.5px]"><Icon name="branch" className="size-4 text-(--d-iris-text)" /><span className="truncate font-semibold">{pane.pr.title}</span><span className="text-(--d-muted)">{pane.pr.num}</span></p>
            <p className="mt-0.5 truncate ps-6 text-[12px] text-(--d-muted)">{pane.pr.sub}</p>
            <p className="mt-2.5 flex flex-wrap gap-1.5 ps-6">{pane.pr.chips.map((c, i) => <Tag key={c} tone={i === 0 ? "success" : "iris"}>{c}</Tag>)}</p>
          </div>
        )}
      </div>
    );
  }

  // devices: the same Vixi on your phone and your laptop
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-(--d-mist)">
      <Header pane={pane} />
      <div className="grid min-h-0 flex-1 grid-cols-[150px_minmax(0,1fr)] items-center gap-5 p-5">
        <figure className="flex flex-col items-center gap-2">
          <div className="flex h-[250px] w-[136px] flex-col gap-2 rounded-[26px] border-[5px] border-ink bg-(--d-paper) p-2.5 pt-5">
            <p className="ms-auto max-w-[95%] rounded-[12px] rounded-ee-[4px] bg-ink px-2 py-1.5 text-[10.5px] leading-[14px] text-paper">{pane.phone.you}</p>
            {approved && <p className="dm-rise rounded-[10px] bg-(--d-mist) px-2 py-1.5 text-[10.5px] leading-[14px] text-ink">{pane.phone.reply}</p>}
          </div>
          <figcaption className="text-[12.5px] text-(--d-muted)">{pane.phone.label}</figcaption>
        </figure>
        <figure className="flex min-w-0 flex-col items-center gap-2">
          <div className="w-full rounded-[12px] border-[5px] border-ink bg-(--d-paper)">
            <div className="flex h-7 items-center gap-1.5 border-b border-(--d-line) px-2.5">
              {[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-(--d-line)" />)}
              <span className="ms-2 truncate text-[11px] text-(--d-muted)">{pane.laptop.file}</span>
            </div>
            <div className="grid gap-1.5 p-3">
              {pane.laptop.lines.map((l, k) => show(k) && <p key={l} className={cx("dm-fade truncate text-[12px] text-ink", k === 0 && "font-semibold")}>{l}</p>)}
              {approved && <p className="dm-fade mt-1 flex items-center gap-1.5 text-[11.5px] font-medium text-(--d-success-text)"><Check className="size-3" />{pane.laptop.note}</p>}
            </div>
          </div>
          <div className="-mt-1 h-2 w-[108%] rounded-b-[8px] bg-[color-mix(in_oklab,var(--ink)_25%,var(--mist))]" />
          <figcaption className="text-[12.5px] text-(--d-muted)">{pane.laptop.label}</figcaption>
        </figure>
      </div>
    </div>
  );
}
