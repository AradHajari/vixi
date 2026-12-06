"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { cx } from "@vixi/ui/lib/cx";

const noop = () => () => {};
/**
 * False in the server HTML and until React hydrates, then true. Controls set aria-disabled until then, so a tap (or
 * an automated click) that lands before the handlers exist waits instead of silently doing nothing. No visual change.
 */
function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

/* Interactive page visuals: small, real controls inside the illustrations (not the app). Calm motion, accessible roles. */

export type Tone = "light" | "ink";

/* ── Segmented control (radiogroup, arrow keys, sliding thumb) ───────────────────────────────────────── */

export function Segmented<T extends string>({
  options, value, onChange, label, tone = "light", className, optionClassName, testId,
}: {
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  tone?: Tone;
  className?: string;
  optionClassName?: string;
  testId?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const ready = useHydrated();
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  const move = (to: number) => {
    const n = (to + options.length) % options.length;
    onChange(options[n].value);
    refs.current[n]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const k = e.key;
    // Right-to-left: the next option sits to the left.
    const fwd = getComputedStyle(e.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const back = fwd === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
    if (k === fwd || k === "ArrowDown") { e.preventDefault(); move(i + 1); }
    else if (k === back || k === "ArrowUp") { e.preventDefault(); move(i - 1); }
    else if (k === "Home") { e.preventDefault(); move(0); }
    else if (k === "End") { e.preventDefault(); move(options.length - 1); }
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-tone={tone}
      data-testid={testId}
      onKeyDown={onKey}
      className={cx("ix-seg", className)}
      style={{ ["--n" as string]: options.length, ["--i" as string]: i }}
    >
      <span aria-hidden className="ix-seg-thumb" />
      {options.map((o, k) => (
        <button
          key={o.value}
          ref={(el) => { refs.current[k] = el; }}
          type="button"
          role="radio"
          aria-checked={k === i}
          tabIndex={k === i ? 0 : -1}
          aria-disabled={ready ? undefined : true}
          onClick={() => onChange(o.value)}
          className={cx("ix-seg-opt", optionClassName)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Crossfade between keyed states in one grid cell; the height eases to the active state's height. */
export function Stack<K extends string>({ active, items, className, live }: { active: K; items: Record<K, ReactNode>; className?: string; live?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | undefined>(undefined);
  useLayoutEffectSafe(() => {
    const el = box.current?.querySelector<HTMLElement>(":scope > [data-on='true']");
    if (!el) return;
    const measure = () => setH(el.offsetHeight);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [active]);
  return (
    <div ref={box} className={cx("ix-stack", className)} style={h === undefined ? undefined : { height: h }} aria-live={live ? "polite" : undefined}>
      {(Object.keys(items) as K[]).map((k) => (
        <div key={k} data-on={k === active} aria-hidden={k !== active} inert={k !== active}>{items[k]}</div>
      ))}
    </div>
  );
}

const useLayoutEffectSafe = typeof window === "undefined" ? useEffect : useLayoutEffect;

/* ── Approval modes ─────────────────────────────────────────────────────────────────────────────────── */

export type Mode = "manual" | "smart" | "auto";
const MODE_IDS: readonly Mode[] = ["manual", "smart", "auto"];
/** Six real permissions (copy: pageVisuals.interactive.modes.examples) and whether Vixi asks first, per level. Sending as you and paying ask in every level. */
const EXAMPLES: readonly Record<Mode, boolean>[] = [
  { manual: false, smart: false, auto: false },
  { manual: true, smart: false, auto: false },
  { manual: true, smart: false, auto: false },
  { manual: true, smart: true, auto: false },
  { manual: true, smart: true, auto: true },
  { manual: true, smart: true, auto: true },
];

function Badge({ asks, ask, does }: { asks: boolean; ask: string; does: string }) {
  return (
    <span className="ix-badge" data-v={asks ? "ask" : "do"}>
      <span data-on={asks} aria-hidden={!asks}>{ask}</span>
      <span data-on={!asks} aria-hidden={asks}>{does}</span>
    </span>
  );
}

/** Manual / Smart / Auto permission level: a real segmented control; the explanation and the six permissions follow the choice. */
export function ModeSelector({ tone = "light", defaultMode = "smart", heading, className }: { tone?: Tone; defaultMode?: Mode; heading?: ReactNode; className?: string }) {
  const [mode, setMode] = useState<Mode>(defaultMode);
  const t = useT("pageVisuals.interactive.modes");
  const ink = tone === "ink";
  const options = MODE_IDS.map((value) => ({ value, label: t(`${value}.label`) }));
  const examples = t.raw<string[]>("examples");
  return (
    <div data-tone={tone} data-mode={mode} data-testid="mode-selector" className={cx("text-[14px]", className)}>
      <div className="flex items-center gap-3">
        {heading ?? <span aria-hidden className={cx("min-w-0 flex-1 truncate max-sm:hidden", ink ? "text-white" : "text-[15px] text-ink")}>{t("label")}</span>}
        <Segmented options={options} value={mode} onChange={setMode} label={t("label")} tone={tone} className="shrink-0 text-[13px] max-sm:w-full sm:ms-auto" optionClassName="sm:!px-3.5" />
      </div>
      <Stack
        live
        active={mode}
        className={cx("mt-3.5 text-[14.5px] leading-snug", ink ? "text-white/80" : "text-ink")}
        items={{ manual: <p>{t("manual.text")}</p>, smart: <p>{t("smart.text")}</p>, auto: <p>{t("auto.text")}</p> }}
      />
      <ul className={cx("mt-3.5 divide-y", ink ? "divide-white/10" : "divide-line")} aria-label={t("examplesLabel")}>
        {EXAMPLES.map((asks, k) => (
          <li key={k} className="flex items-center gap-3 py-2.5">
            <span className={cx("min-w-0 flex-1 truncate", ink ? "text-white" : "text-ink")}>{examples[k]}</span>
            <span className="sr-only">{asks[mode] ? t("asks") : t("doesIt")}</span>
            <span aria-hidden><Badge asks={asks[mode]} ask={t("asks")} does={t("doesIt")} /></span>
          </li>
        ))}
      </ul>
      <p className={cx("mt-2 text-[12.5px]", ink ? "text-white/55" : "text-muted")}>{t("always")}</p>
    </div>
  );
}

/* ── Approvals: green Approve, secondary Deny, a short result state, then a reset ───────────────────── */

type ApprovalState = "idle" | "done" | "denied";
const ApprovalCtx = createContext<{ state: ApprovalState; set: (s: ApprovalState) => void } | null>(null);

/** Wraps one approval card so its status lines and buttons share a state. Resets after a moment. */
export function ApprovalScope({ children, className, tone = "light", resetMs = 3200 }: { children: ReactNode; className?: string; tone?: Tone; resetMs?: number }) {
  const [state, set] = useState<ApprovalState>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => set("idle"), resetMs);
    return () => clearTimeout(t);
  }, [state, resetMs]);
  return (
    <ApprovalCtx.Provider value={{ state, set }}>
      <div data-approval data-state={state} data-tone={tone} className={className}>{children}</div>
    </ApprovalCtx.Provider>
  );
}

function useApproval() {
  const c = useContext(ApprovalCtx);
  if (!c) throw new Error("ApprovalScope missing");
  return c;
}

/** A status line that crossfades with the approval state. */
export function ApprovalText({ idle, done, denied, className }: { idle: ReactNode; done: ReactNode; denied?: ReactNode; className?: string }) {
  const { state } = useApproval();
  // Not a live region: ApprovalActions announces the result once (role="status").
  return <Stack active={state} className={className} items={{ idle, done, denied: denied ?? idle }} />;
}

/** Approve (green) + optional Deny. Pressing shows a result pill in place, then the card resets. */
export function ApprovalActions({
  approve, done, deny, denied: deniedProp, disabled, className, size = "md",
}: { approve: string; done: string; deny?: string; denied?: string; disabled?: boolean; className?: string; size?: "sm" | "md" }) {
  const { state, set } = useApproval();
  const t = useT("pageVisuals.interactive");
  const denied = deniedProp ?? t("notSent");
  const ready = useHydrated();
  const h = size === "sm" ? "!min-h-[38px] !text-[14px]" : "";
  // The pressed row goes inert while the result shows, which would drop keyboard focus to <body>: hold it on this box
  // (tabIndex -1) meanwhile and hand it back to the pressed button when the card resets.
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLButtonElement | null>(null);
  const press = (b: HTMLButtonElement, next: ApprovalState) => {
    if (b === document.activeElement) { pressed.current = b; box.current?.focus({ preventScroll: true }); }
    set(next);
  };
  useEffect(() => {
    if (state !== "idle" || !pressed.current) return;
    if (document.activeElement === box.current) pressed.current.focus({ preventScroll: true });
    pressed.current = null;
  }, [state]);
  return (
    <div ref={box} tabIndex={-1} className={cx("ix-actions outline-none", className)} data-state={state}>
      <div className={cx("ix-actions-row grid gap-2.5", deny ? "grid-cols-2" : "grid-cols-1")} aria-hidden={state !== "idle"} inert={state !== "idle"}>
        {deny && <button type="button" className={cx("ix-btn ix-btn-deny", h)} tabIndex={state === "idle" ? 0 : -1} aria-disabled={ready ? undefined : true} onClick={(e) => press(e.currentTarget, "denied")}>{deny}</button>}
        <button type="button" className={cx("ix-btn ix-btn-approve", h)} disabled={disabled} tabIndex={state === "idle" ? 0 : -1} aria-disabled={ready ? undefined : true} onClick={(e) => press(e.currentTarget, "done")}>{approve}</button>
      </div>
      <span className="ix-result" data-v="done" data-testid="approval-done" aria-hidden={state !== "done"}>{done}</span>
      <span className="ix-result" data-v="denied" aria-hidden={state !== "denied"}>{denied}</span>
      <span className="sr-only" role="status">{state === "done" ? done : state === "denied" ? denied : ""}</span>
    </div>
  );
}

/* ── Payment card: spend-limit choice + green approve ───────────────────────────────────────────────── */

const LIMITS = ["250", "500", "1000"] as const;
type Limit = (typeof LIMITS)[number];

/** The approve area of the signed-payment sheet: pick a per-purchase limit; over it, Vixi can't pay. */
export function PaymentApproval({ amount = 289.4, header, children }: { amount?: number; header?: ReactNode; children?: ReactNode }) {
  const [limit, setLimit] = useState<Limit>("500");
  const t = useT("pageVisuals.interactive.payment");
  const num = new Intl.NumberFormat(t.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const whole = new Intl.NumberFormat(t.locale);
  const over = amount > Number(limit);
  const amt = t("money", { value: num.format(amount) });
  const limits = LIMITS.map((value) => ({ value, label: t("money", { value: whole.format(Number(value)) }) }));
  return (
    <ApprovalScope>
      {header}
      <dl className="mt-6 divide-y divide-line border-y border-line text-[14px]">
        <div className="flex justify-between py-3"><dt className="text-muted">{t("card")}</dt><dd className="font-medium text-ink" dir="ltr">Visa •• 4242</dd></div>
        <div className="flex items-center justify-between gap-3 py-2.5">
          <dt className="text-muted">{t("limit")}</dt>
          <dd><Segmented options={limits} value={limit} onChange={setLimit} label={t("limitLabel")} testId="spend-limit" className="text-[12.5px]" optionClassName="!px-2.5 !py-1" /></dd>
        </div>
        <div className="flex justify-between py-3"><dt className="text-muted">{t("uses")}</dt><dd className="font-medium text-ink">{t("singleUse")}</dd></div>
      </dl>
      {children}
      <div className="mt-6 min-h-[44px]">
        {/* One polite line for the limit check; the approval result is announced by ApprovalActions. */}
        <span className="sr-only" role="status">{over ? t("over.title") : ""}</span>
        <Stack
          active={over ? "over" : "ok"}
          items={{
            ok: <ApprovalText
              idle={<><p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("idle.title")}</p><p className="mt-0.5 text-[13px] leading-snug text-muted">{t("idle.body")}</p></>}
              done={<><p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("done.title")}</p><p className="mt-0.5 text-[13px] leading-snug text-muted">{t("done.body")}</p></>}
            />,
            over: <><p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("over.title")}</p><p className="mt-0.5 text-[13px] leading-snug text-muted">{t("over.body", { amount: amt, limit: t("money", { value: whole.format(Number(limit)) }) })}</p></>,
          }}
        />
      </div>
      <ApprovalActions className="mt-5" approve={t("approve", { amount: amt })} done={t("paid", { amount: amt })} disabled={over} />
    </ApprovalScope>
  );
}

/* ── Folders you allow ──────────────────────────────────────────────────────────────────────────────── */

const FolderIcon = ({ on }: { on: boolean }) => (
  <svg viewBox="0 0 20 20" className={cx("ix-dim size-5 shrink-0", on ? "text-iris" : "text-faint")} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.4l1.6 1.8H16A1.5 1.5 0 0 1 17.5 7.8v6.7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z" /></svg>
);

/** A switch per folder; the header says how many folders Vixi can see. */
export function FolderToggles({ device, rows, glyph }: { device: string; rows: ReadonlyArray<readonly [string, boolean]>; glyph?: ReactNode }) {
  const [on, setOn] = useState<boolean[]>(() => rows.map(([, v]) => v));
  const ready = useHydrated();
  const id = useId();
  const t = useT("pageVisuals.interactive");
  const n = on.filter(Boolean).length;
  const count = t("folders", { n });
  return (
    <div data-testid="folder-toggles">
      <div className="flex items-center justify-between px-3 pb-2 pt-2 sm:px-4">
        <div>
          <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{device}</p>
          <p className="text-[12.5px] text-muted" aria-live="polite" data-testid="folder-count">
            <span key={n} className="ix-pop inline-block">{count}</span>
          </p>
        </div>
        {glyph}
      </div>
      <ul className="divide-y divide-line">
        {rows.map(([p], k) => (
          <li key={p} className="ix-row flex items-center gap-3 px-3 py-3 sm:px-4">
            <FolderIcon on={on[k]} />
            <label htmlFor={`${id}-${k}`} dir="ltr" className={cx("ix-dim min-w-0 flex-1 cursor-pointer truncate text-start font-mono text-[13.5px]", on[k] ? "text-ink" : "text-muted")}>{p}</label>
            <button
              id={`${id}-${k}`}
              type="button"
              role="switch"
              aria-checked={on[k]}
              aria-disabled={ready ? undefined : true}
              className="ix-switch"
              onClick={() => setOn((s) => s.map((v, j) => (j === k ? !v : v)))}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Memory: edit or forget a fact ──────────────────────────────────────────────────────────────────── */

export function MemoryList({ facts }: { facts: readonly string[] }) {
  const [items, setItems] = useState(() => facts.map((text) => ({ text, gone: false })));
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const ready = useHydrated();
  const t = useT("pageVisuals.interactive.memory");
  const save = (k: number) => {
    const t = draft.trim();
    setItems((s) => s.map((it, j) => (j === k && t ? { ...it, text: t } : it)));
    setEditing(null);
  };
  return (
    <ul className="space-y-2" data-testid="memory-list">
      {items.map((it, k) => (
        <li key={k} className={cx("ix-row flex min-h-[46px] items-center gap-3 rounded-2xl bg-paper px-4 py-2.5 ring-1 ring-line", it.gone && "opacity-60")}>
          {editing === k ? (
            <input
              autoFocus
              aria-label={t("editLabel")}
              className="ix-mem-input flex-1 text-[14.5px] text-ink"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => save(k)}
              onKeyDown={(e) => { if (e.key === "Enter") save(k); if (e.key === "Escape") setEditing(null); }}
            />
          ) : (
            <span className={cx("ix-dim min-w-0 flex-1 truncate text-[14.5px] text-ink", it.gone ? "line-through decoration-[var(--faint)]" : "decoration-transparent")}>{it.text}</span>
          )}
          <span className="flex shrink-0 items-center gap-3 text-[12.5px] font-medium">
            {it.gone ? (
              <>
                <span className="text-muted">{t("forgotten")}</span>
                <button type="button" className="ix-link text-iris" onClick={() => setItems((s) => s.map((x, j) => (j === k ? { ...x, gone: false } : x)))}>{t("undo")}</button>
              </>
            ) : editing === k ? (
              <button type="button" className="ix-link text-iris" onMouseDown={(e) => e.preventDefault()} onClick={() => save(k)}>{t("save")}</button>
            ) : (
              <>
                <button type="button" className="ix-link text-iris" aria-disabled={ready ? undefined : true} aria-label={t("editItem", { text: it.text })} onClick={() => { setDraft(it.text); setEditing(k); }}>{t("edit")}</button>
                <button type="button" className="ix-link text-[var(--danger-text)]" aria-disabled={ready ? undefined : true} aria-label={t("forgetItem", { text: it.text })} onClick={() => setItems((s) => s.map((x, j) => (j === k ? { ...x, gone: true } : x)))}>{t("forget")}</button>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
