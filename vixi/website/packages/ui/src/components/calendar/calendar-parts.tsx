"use client";
// Smaller pieces of the Calendar page: the segmented switch, the quick-add / Ask Vixi field, the recurring-scope dialog,
// the calendar list (accounts, colour dots, the "Vixi AI tasks" layer), the connect and needs-access notices, the
// suggestions bar and the loading skeleton. All built from the system primitives (docs/design/SYSTEM.md).
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { CalAccountDto, CalendarDto, QuickParseResult, RecurScope } from "@hermes/protocol";
import Link from "../../platform/router";
import { cx, Modal, Skeleton, Spinner } from "../ui";
import { Icon } from "../app/icons";
import { fmtDateTime, fmtTimeRange, type CalView } from "./dates";

type T = (k: string, v?: Record<string, string | number>) => string;

/** The system segmented control (.seg) as a radiogroup. A value that is not among the options shows no thumb. */
export function Seg<V extends string>({ value, options, onChange, label, className, disabled }: {
  value: V | null; options: Array<{ value: V; label: string; keys?: string }>; onChange: (v: V) => void; label: string; className?: string; disabled?: boolean;
}) {
  const i = options.findIndex((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} className={cx("seg", className)} style={{ ["--n" as string]: options.length, ["--i" as string]: Math.max(0, i) } as CSSProperties}>
      <span aria-hidden className="seg-thumb" style={i < 0 ? { opacity: 0 } : undefined} />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} className="seg-opt" onClick={() => onChange(o.value)}
          aria-keyshortcuts={o.keys} title={o.keys ? `${o.label} (${o.keys.toUpperCase()})` : undefined}>{o.label}</button>
      ))}
    </div>
  );
}

/** One quiet field, two modes: Add ("Dinner with Sam Fri 7pm at Nora" → live preview → Enter) and Ask Vixi (sparkle). */
export function QuickBar({ t, locale, mode, setMode, parse, onAdd, onAsk, inputRef }: {
  t: T; locale?: string; mode: "add" | "ask"; setMode: (m: "add" | "ask") => void;
  parse: (text: string) => Promise<QuickParseResult | null>; onAdd: (r: QuickParseResult, text: string) => void; onAsk: (text: string) => Promise<void>;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<QuickParseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    if (mode !== "add" || text.trim().length < 3) { setPreview(null); return; }
    const n = ++seq.current;
    const id = setTimeout(() => { void parse(text).then((r) => { if (n === seq.current) setPreview(r); }); }, 260);
    return () => clearTimeout(id);
  }, [text, mode, parse]);
  const submit = async () => {
    const v = text.trim();
    if (!v || busy) return;
    if (mode === "ask") {
      setBusy(true);
      try { await onAsk(v); setText(""); } finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      // The date reader cannot be reached: the words are kept as a to-do instead of Enter doing nothing.
      const r: QuickParseResult = (preview && seq.current ? preview : await parse(v)) ?? { kind: "todo", todo: { title: v }, confidence: 0 };
      onAdd(r, v); setText(""); setPreview(null);
    } finally { setBusy(false); }
  };
  const ev = preview?.kind === "event" ? preview.event : null;
  const shown = mode === "add" && !!preview;
  return (
    <div className="cal-quick" data-mode={mode}>
      <form className="search" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => { setMode(mode === "add" ? "ask" : "add"); inputRef.current?.focus(); }}
          aria-label={mode === "add" ? t("quick.switchAsk") : t("quick.switchAdd")} title={mode === "add" ? t("quick.switchAsk") : t("quick.switchAdd")} aria-pressed={mode === "ask"}>
          <Icon name={mode === "add" ? "plus" : "sparkle"} className="size-4" />
        </button>
        <input
          ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} enterKeyHint={mode === "ask" ? "send" : "done"} data-testid="quick-add"
          placeholder={mode === "add" ? t("quick.addPlaceholder") : t("quick.askPlaceholder")} aria-label={mode === "add" ? t("quick.add") : t("quick.ask")}
          onKeyDown={(e) => { if (e.key === "Escape") { setText(""); (e.target as HTMLInputElement).blur(); } }}
        />
        {busy ? <Spinner className="me-1.5 size-4" /> : text.trim() && <button type="submit" className="icon-btn icon-btn-sm vx-pop" aria-label={mode === "add" ? t("quick.add") : t("quick.ask")}><Icon name={mode === "add" ? "check" : "send"} className="size-4" /></button>}
      </form>
      <div className="cal-quick-preview menu pop" data-state={shown ? "open" : "closed"} aria-live="polite">
        {shown && preview && (
          ev ? (
              <span><b>{ev.title}</b> · {ev.start ? `${fmtDateTime(Date.parse(ev.start), locale)}${ev.end ? ` – ${fmtTimeRange(Date.parse(ev.start), Date.parse(ev.end), locale).split(/[–-]/).pop()?.trim()}` : ""}` : t("quick.noTime")}{ev.location ? ` · ${ev.location}` : ""}</span>
          ) : (
            <span>{t("quick.todo")}: <b>{preview.todo?.title}</b>{preview.todo?.dueDate ? ` · ${preview.todo.dueDate}` : ""}</span>
          )
        )}
      </div>
    </div>
  );
}

/** This event / This and following / All events. */
export function ScopeDialog({ open, kind, t, onPick, onClose }: { open: boolean; kind: "save" | "delete" | "move"; t: T; onPick: (s: RecurScope) => void; onClose: () => void }) {
  const [v, setV] = useState<RecurScope>("this");
  useEffect(() => { if (open) setV("this"); }, [open]);
  return (
    <Modal open={open} onClose={onClose} size="sm" title={kind === "delete" ? t("scope.deleteTitle") : t("scope.editTitle")}
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>{t("scope.cancel")}</button><button type="button" className={cx("btn", kind === "delete" ? "btn-danger" : "btn-primary")} onClick={() => onPick(v)} data-testid="scope-ok">{kind === "delete" ? t("scope.delete") : t("scope.ok")}</button></>}>
      <div role="radiogroup" aria-label={t("scope.label")} className="group">
        {(["this", "following", "all"] as const).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={v === s} className="group-row" onClick={() => setV(s)}>
            <span className="group-title flex-1">{t(`scope.${s}`)}</span>
            {v === s && <Icon name="check" className="menu-check vx-pop" strokeWidth={2.4} />}
          </button>
        ))}
      </div>
    </Modal>
  );
}

const PROVIDER: Record<string, string> = { vixi: "Vixi AI", google: "Google", microsoft: "Outlook", caldav: "iCloud", device: "This device", calendly: "Calendly" };

/** Calendars grouped by account: quiet rows with a colour dot (filled = shown), then the Vixi AI tasks layer. */
export function CalendarList({ accounts, calendars, showAi, t, onToggle, onToggleAi }: {
  accounts: CalAccountDto[]; calendars: CalendarDto[]; showAi: boolean; t: T; onToggle: (c: CalendarDto) => void; onToggleAi: () => void;
}) {
  const groups = accounts.map((a) => ({ a, cals: calendars.filter((c) => c.accountId === a.id) })).filter((g) => g.cals.length);
  const orphan = calendars.filter((c) => !accounts.some((a) => a.id === c.accountId));
  if (orphan.length) groups.push({ a: { id: "_", provider: "vixi", connectionId: null, label: "", status: "ok", lastSyncAt: null, canWrite: true }, cals: orphan });
  return (
    <div className="cal-list">
      {groups.map(({ a, cals }) => (
        <div key={a.id} role="group" aria-label={a.label || PROVIDER[a.provider]}>
          <p className="cal-list-label">
            <span className="truncate">{a.provider === "vixi" ? "Vixi AI" : a.label || PROVIDER[a.provider]}</span>
            {a.status === "syncing" && <Spinner className="size-3" />}
            {(a.status === "needs_auth" || a.status === "error") && <Icon name="alert" className="size-3.5 shrink-0 text-warn" aria-label={t("side.accountProblem")} />}
          </p>
          <ul>
            {cals.map((c) => (
              <li key={c.id}>
                <button type="button" className="cal-list-row" aria-pressed={c.visible} onClick={() => onToggle(c)} aria-label={t(c.visible ? "side.hide" : "side.show", { name: c.name })}>
                  <span className="cal-list-dot" style={{ ["--c" as string]: c.color }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {c.access === "reader" && <Icon name="lock" className="size-3 shrink-0 text-faint-text" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <button type="button" className="cal-list-row" aria-pressed={showAi} onClick={onToggleAi} aria-label={t(showAi ? "side.hideAi" : "side.showAi")}>
        <span className="cal-list-dot" style={{ ["--c" as string]: "var(--accent)" }} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t("side.aiLayer")}</span>
        <Icon name="sparkle" className="size-3.5 shrink-0 text-faint-text" aria-hidden />
      </button>
    </div>
  );
}

/** "Your Vixi calendar is ready" + Connect Google / Outlook / iCloud (shown until something is connected or dismissed). */
export function ConnectStrip({ t, onDismiss }: { t: T; onDismiss: () => void }) {
  const items = [
    { id: "google", name: "Google Calendar", short: "Google", href: "/app/connections?connect=google" },
    { id: "microsoft", name: "Outlook", short: "Outlook", href: "/app/connections?connect=microsoft" },
    { id: "icloud", name: "iCloud", short: "iCloud", href: "/app/connections?connect=caldav" },
  ];
  return (
    <div className="card cal-connect vx-fade" role="region" aria-label={t("connect.label")}>
      <div className="cal-connect-text">
        <p className="cal-connect-title">{t("connect.title")}</p>
        <p className="cal-connect-body">{t("connect.body")}</p>
      </div>
      <div className="cal-connect-actions">
        {items.map((i) => <Link key={i.id} href={i.href} className="btn btn-secondary btn-sm" aria-label={i.name}>{i.short}</Link>)}
        <button type="button" className="icon-btn" onClick={onDismiss} aria-label={t("connect.dismiss")} title={t("connect.dismiss")}><Icon name="x" className="size-[18px]" /></button>
      </div>
    </div>
  );
}

/** "Vixi can see this account but can't change it yet" + Allow. */
export function NeedsWrite({ href, text, cta }: { href: string; text: string; cta: string }) {
  return (
    <div className="cal-banner vx-fade" data-testid="needs-write">
      <Icon name="lock" />
      <span className="min-w-0 flex-1">{text}</span>
      <Link href={href} className="btn btn-secondary btn-sm">{cta}</Link>
    </div>
  );
}

/** Floating bar while suggestions are on the grid: Accept all / Discard. */
export function GhostBar({ count, t, busy, onAcceptAll, onDiscard }: { count: number; t: T; busy: boolean; onAcceptAll: () => void; onDiscard: () => void }) {
  return (
    <div className="cal-ghostbar vx-rise" role="status" data-testid="ghost-bar">
      <Icon name="sparkle" />
      <span className="min-w-0 flex-1 truncate">{t("ghost.count", { count })}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onDiscard}>{t("ghost.discard")}</button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onAcceptAll} disabled={busy}>{busy ? <Spinner className="size-4" /> : <Icon name="check" className="size-4" />}{t("ghost.acceptAll")}</button>
    </div>
  );
}

// Where the placeholder blocks sit in each column (top %, height %): looks like a week, never the same column twice in a row.
const SKEL_BLOCKS: Array<Array<[number, number]>> = [[[12, 9], [44, 14]], [[20, 16], [58, 8]], [[12, 9], [34, 10], [66, 12]], [[26, 12]], [[12, 9], [50, 18]], [[38, 10]], [[18, 8], [62, 10]]];

/** Loading: the shape of the view that is about to appear (columns of blocks, a month of cells, or agenda rows). */
export function CalSkeleton({ view, days, gutter, label }: { view: CalView; days: number; gutter: number; label: string }) {
  if (view === "agenda") {
    return (
      <div className="cal-skel" role="status" aria-label={label} aria-busy="true" data-testid="calendar-loading">
        <div className="cal-skel-list">
          {[3, 2, 3].map((n, g) => (
            <div key={g} className="grid gap-3">
              <Skeleton className="h-3.5 w-32" />
              {Array.from({ length: n }, (_, i) => (
                <div key={i} className="cal-skel-row"><Skeleton className="h-3.5 w-14" /><Skeleton className="h-9 w-[3px]" /><div className="grid flex-1 gap-1.5"><Skeleton className="h-3.5 w-48 max-w-full" /><Skeleton className="h-3 w-28" /></div></div>
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (view === "month") {
    return (
      <div className="cal-skel" role="status" aria-label={label} aria-busy="true" data-testid="calendar-loading">
        <div className="cal-skel-head" style={{ ["--days" as string]: 7 }}>{Array.from({ length: 7 }, (_, i) => <span key={i}><Skeleton className="h-3 w-8" /></span>)}</div>
        <div className="cal-skel-month">
          {Array.from({ length: 42 }, (_, i) => (
            <div key={i} className="cal-skel-cell"><Skeleton className="size-4 rounded-full" />{i % 3 === 0 && <Skeleton className="h-3 w-4/5" />}{i % 5 === 1 && <Skeleton className="h-3 w-3/5" />}</div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="cal-skel" role="status" aria-label={label} aria-busy="true" data-testid="calendar-loading" style={{ ["--days" as string]: days, ["--cal-gutter" as string]: `${gutter}px` }}>
      <div className="cal-skel-head">{Array.from({ length: days }, (_, i) => <span key={i}><Skeleton className="h-3.5 w-12" /></span>)}</div>
      <div className="cal-skel-cols">
        {Array.from({ length: days }, (_, i) => (
          <div key={i} className="cal-skel-col">
            {SKEL_BLOCKS[i % SKEL_BLOCKS.length]!.map(([top, h]) => <div key={top} className="grid" style={{ top: `${top}%`, height: `${h}%` }}><Skeleton className="rounded-md" /></div>)}
          </div>
        ))}
      </div>
    </div>
  );
}
