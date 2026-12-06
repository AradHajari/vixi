"use client";
// The browser panel: a Chrome-like window replaying what Vixi did in a browser (Vixi's own or the user's Chrome),
// step by step, with a cursor that glides to each click, a typing bubble and a scrubbable timeline.
import { shotSrc } from "../../../lib/image-src";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/provider";
import { maskIfSecret, type BrowserFrame, type ToolCall } from "@hermes/client";
import { describeToolText as describeTool, browserLabelText as browserLabel } from "../../../lib/tool-text";
import { useResolvedShots } from "../files-ui";
import { useDock, useWorkspace } from "./context";
import { Empty, Skeleton } from "../../ui";
import { StatusMark, callLabel } from "./details";
import { Glyph, Spin, cx } from "./glyphs";
import { CHIP_POINT, browserTurns, cursorPoints, frameIndex, hostLabel, pickTurn, relTime, type BrowserTurn, type Point } from "./model";

const NAV = new Set(["open", "navigate", "back", "forward", "reload"]);
const STEP_MS = 1100;

/** Only real pages: tool output sometimes carries chrome-extension:// or chrome:// targets (service workers, new tab). */
const webUrl = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined);

function splitUrl(url?: string): { host: string; path: string; secure: boolean } {
  if (!url) return { host: "", path: "", secure: true };
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`);
    const path = (u.pathname === "/" ? "" : u.pathname) + u.search;
    return { host: u.hostname.replace(/^www\./, ""), path, secure: u.protocol === "https:" };
  } catch { return { host: url, path: "", secure: false }; }
}

function useReducedMotion() {
  const [r, setR] = useState(false);
  useEffect(() => {
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!m) return;
    setR(m.matches);
    const on = () => setR(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return r;
}

/** Text that types itself in (instantly with reduced motion). */
function TypeOut({ text }: { text: string }) {
  const reduced = useReducedMotion();
  const [n, setN] = useState(reduced ? text.length : 0);
  useEffect(() => {
    if (reduced) { setN(text.length); return; }
    setN(0);
    const per = Math.max(28, Math.min(70, 1000 / Math.max(1, text.length)));
    let i = 0;
    let tick: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      tick = setInterval(() => { i++; setN(i); if (i >= text.length) clearInterval(tick); }, per);
    }, 380);
    return () => { clearTimeout(start); clearInterval(tick); };
  }, [text, reduced]);
  return <>{text.slice(0, n)}<span className="ws-caret" aria-hidden /></>;
}

/* ---------------- address row ---------------- */

/** The page's address and whose browser it is ("Live · Vixi's browser" while Vixi is using it). */
export function BrowserChrome({ frame, label, where, live, compact }: { frame?: BrowserFrame; label: string; where: "user" | "cloud"; live: boolean; compact?: boolean }) {
  const t = useT("app.workspace.browser");
  const url = webUrl(frame?.url);
  const { host, path, secure } = splitUrl(url);
  const loading = frame?.status === "running" && NAV.has(frame.action.kind);
  return (
    <div className="flex items-center gap-2">
      <div className="search ws-address select-none" title={url}>
        {loading ? <Spin size={14} /> : <Glyph name={secure ? "lock" : "alert"} size={14} />}
        {host
          ? <span key={url} className="vx-fade min-w-0 truncate"><span className="font-medium text-text">{host}</span>{path}</span>
          : <span className="truncate text-faint-text">{t("newTab")}</span>}
      </div>
      <span className={cx("badge max-w-[46%] shrink-0", live && "badge-accent")}>
        {live ? <span className="dot ws-live" aria-hidden /> : !compact && <Glyph name={where === "user" ? "laptop" : "sparkle"} size={12} className="shrink-0" />}
        <span className="min-w-0 truncate">{live ? t("liveLabel", { label }) : label}</span>
      </span>
    </div>
  );
}

/* ---------------- viewport ---------------- */

function SkeletonBar({ busy, className }: { busy: boolean; className: string }) {
  return busy ? <Skeleton className={className} /> : <div aria-hidden className={cx("rounded-lg bg-surface-2", className)} />;
}

/** A page that has no picture yet, shaped like a page. It shimmers only while the step is running. */
function PageSkeleton({ busy }: { busy: boolean }) {
  const B = SkeletonBar;
  return (
    <div className="absolute inset-0 bg-bg p-[6%]" aria-hidden>
      <div className="flex items-center gap-[3%]"><B busy={busy} className="size-5" /><B busy={busy} className="h-2.5 w-[24%]" /><span className="flex-1" /><B busy={busy} className="h-2.5 w-[12%]" /><B busy={busy} className="h-2.5 w-[12%]" /></div>
      <B busy={busy} className="mt-[7%] h-4 w-[46%]" />
      <B busy={busy} className="mt-[3%] h-2.5 w-[68%]" />
      <div className="mt-[6%] grid grid-cols-3 gap-[3%]">{[0, 1, 2].map((i) => <B key={i} busy={busy} className="aspect-[4/3]" />)}</div>
      <B busy={busy} className="mt-[6%] h-2.5 w-[80%]" />
      <B busy={busy} className="mt-[2.5%] h-2.5 w-[56%]" />
    </div>
  );
}

function CursorArrow() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden className="drop-shadow-sm">
      <path d="M5 3.2l13.6 7.9-6 1.4-2.9 5.9z" fill="var(--ink)" stroke="var(--paper)" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

const NO_FRAMES: BrowserFrame[] = [];
const pos = (p: { x: number; y: number }) => ({ ["--cx" as string]: String(p.x), ["--cy" as string]: String(p.y) });

export const Viewport = memo(function Viewport({ frames, index, point, info }: {
  frames: BrowserFrame[]; index: number; point: Point | null; info?: { label: string; target?: string; icon: string };
}) {
  const t = useT("app.workspace.browser");
  const f = frames[index];
  const images = useMemo(() => [...new Set(frames.map((x) => shotSrc(x.image)).filter((x): x is string => !!x))], [frames]);
  const host = webUrl(f?.url) ? hostLabel(f!.url!) : undefined;
  const a = f?.action;
  const pointer = a && (a.kind === "click" || a.kind === "select");
  const typing = a?.kind === "type" && a.text !== undefined ? maskIfSecret(a.text) : null;
  // One label at a time: the element chip for clicks, the typing bubble for typing; the bottom caption only when
  // nothing on the page already says what happened (navigation, scroll, reading…).
  const chip = !!(point && !point.exact && f?.target && pointer);
  const onPage = chip || typing !== null || (a?.kind === "press" && !!a.key);
  const key = f ? `${f.callId}:${index}` : "none";
  return (
    <div className="ws-vp relative aspect-[16/10] w-full overflow-hidden bg-bg">
      {!shotSrc(f?.image) && <PageSkeleton busy={f?.status === "running"} />}
      {images.map((src) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={src.length + src.slice(-24)} src={src} alt={src === shotSrc(f?.image) ? (host ? t("screenshotOf", { host }) : t("screenshot")) : ""}
          className={cx("ws-shot absolute inset-0 size-full object-cover object-top", src === shotSrc(f?.image) ? "opacity-100" : "opacity-0")} draggable={false} />
      ))}
      {a && NAV.has(a.kind) && <span key={`p${key}`} className={cx("ws-progress", f.status === "running" ? "is-running" : "is-done")} aria-hidden />}
      {a?.kind === "scroll" && (
        <span key={`s${key}`} className={cx("ws-scroll", a.direction === "up" && "is-up")} aria-hidden><span className="ws-scroll-thumb" /></span>
      )}
      {chip && (
        <span key={`c${key}`} className="ws-target" style={pos(point!)}>
          <Glyph name={a?.kind === "type" ? "keyboard" : "cursor"} size={12} />
          <span className="truncate">{f!.target}</span>
        </span>
      )}
      {point && pointer && <span key={`r${key}`} className="ws-ripple" style={pos(point)} aria-hidden />}
      {point && (
        <span className="ws-cursor" style={pos(point)} aria-hidden><CursorArrow /></span>
      )}
      {typing !== null && (
        <span key={`t${key}`} className="ws-typing" style={pos(point ?? CHIP_POINT)}>
          <Glyph name="keyboard" size={12} className="shrink-0 text-muted" />
          <span className="truncate font-medium"><TypeOut text={typing} /></span>
        </span>
      )}
      {a?.kind === "press" && a.key && (
        <span key={`k${key}`} className="ws-typing" style={pos(point ?? CHIP_POINT)}><kbd className="kbd">{a.key === "Enter" ? "⏎ Enter" : a.key}</kbd></span>
      )}
      {info && !onPage && (
        <span key={`i${key}`} className="ws-caption" role="status">
          {f?.status === "running" ? <Spin size={11} /> : <Glyph name={info.icon} size={12} />}
          <span className="truncate">{info.label}{info.target && <span className="text-muted"> {info.target}</span>}</span>
        </span>
      )}
    </div>
  );
});

/* ---------------- labels ---------------- */

function frameInfo(f: BrowserFrame, call: ToolCall | undefined) {
  if (!call) {
    const d = describeTool(`browser_${f.action.kind}`, null);
    return { label: f.status === "running" ? d.running : d.done, target: f.target ?? d.target, icon: d.icon as string };
  }
  const d = callLabel(call, f.action.ref ? f.target : undefined);
  return { label: d.label, target: d.target, icon: d.icon as string };
}

/* ---------------- panel ---------------- */

function BrowserEmpty() {
  const t = useT("app.workspace.browser");
  return (
    <div className="vx-rise grid h-full place-items-center">
      <Empty icon={<Glyph name="web" size={22} />} title={t("empty.title")}>{t("empty.body")}</Empty>
    </div>
  );
}

export function BrowserPanel() {
  const t = useT("app.workspace.browser");
  const w = useWorkspace();
  const turns = useMemo(() => browserTurns(w.feed.messages), [w.feed.messages]);
  const calls = useMemo(() => {
    const m = new Map<string, ToolCall>();
    for (const msg of w.feed.messages) for (const c of msg.tools) m.set(c.id, c);
    return m;
  }, [w.feed.messages]);
  const [turnId, setTurnId] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  // A tool card asked to see this step.
  const { focusTick } = useDock();
  const [focusSeen, setFocusSeen] = useState<string | null>(null);
  const focus = w.focusedCallId;
  const focusKey = focus ? `${focus}#${focusTick}` : null;
  if (focus && focusKey !== focusSeen) {
    const t = turns.find((x) => x.frames.some((f) => f.callId === focus));
    if (t) { setFocusSeen(focusKey); setTurnId(t.id); setSel(t.frames.findIndex((f) => f.callId === focus)); setPlaying(false); }
  }

  const turn = pickTurn(turns, { turnId });
  // A new browser turn starting while in live mode takes over.
  const lastTurnId = turns[turns.length - 1]?.id;
  const prevLast = useRef(lastTurnId);
  useEffect(() => {
    if (prevLast.current !== lastTurnId && sel === null) setTurnId(null);
    prevLast.current = lastTurnId;
  }, [lastTurnId, sel]);

  // Instance-side screenshots (cloud browser) become images here, each step keeping its own.
  const frames = useResolvedShots(turn?.frames ?? NO_FRAMES, !!turn?.streaming);
  const idx = frameIndex(frames, sel);
  const live = !!turn?.streaming && sel === null;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setSel((s) => {
        const cur = s ?? frames.length - 1;
        if (cur >= frames.length - 1) { setPlaying(false); return s; }
        return cur + 1;
      });
    }, STEP_MS);
    return () => clearInterval(t);
  }, [playing, frames.length]);

  if (!turn || !frames.length) return <BrowserEmpty />;

  const points = cursorPoints(frames);
  const f = frames[idx]!;
  const label = browserLabel(f.action);
  const replay = () => { setSel(0); setPlaying(true); };
  const go = (i: number) => { setPlaying(false); setSel(Math.min(Math.max(0, i), frames.length - 1)); };

  return (
    <div className="flex min-h-full flex-col gap-3 p-4">
      {turns.length > 1 && <TurnPicker turns={turns} turn={turn} onPick={(id) => { setTurnId(id); setSel(null); setPlaying(false); }} />}
      <BrowserChrome frame={f} label={label} where={f.action.where} live={live} />
      <div className="ws-frame">
        <Viewport frames={frames} index={idx} point={points[idx] ?? null} info={frameInfo(f, calls.get(f.callId))} />
      </div>

      <Transport
        count={frames.length} index={idx} playing={playing} streaming={!!turn.streaming} live={live}
        onPlay={() => (playing ? setPlaying(false) : idx >= frames.length - 1 ? replay() : (setSel(idx), setPlaying(true)))}
        onStep={(d) => go(idx + d)} onSeek={go} onLive={() => { setPlaying(false); setSel(null); }}
      />

      <ol className="vx-stagger -mx-2" aria-label={t("steps")}>
        {frames.map((fr, i) => {
          const info = frameInfo(fr, calls.get(fr.callId));
          return (
            <TimelineRow key={fr.callId} active={i === idx} future={i > idx} onClick={() => go(i)}
              icon={info.icon} label={info.label} target={info.target} status={fr.status} time={relTime(fr.at, frames[0]!.at)} />
          );
        })}
      </ol>
    </div>
  );
}

function TurnPicker({ turns, turn, onPick }: { turns: BrowserTurn[]; turn: BrowserTurn; onPick: (id: string) => void }) {
  const t = useT("app.workspace.browser");
  return (
    <label className="flex items-center gap-2 text-fs-13 text-muted">
      <span className="shrink-0">{t("session")}</span>
      <select value={turn.id} onChange={(e) => onPick(e.target.value)} className="select input-sm min-w-0 flex-1 truncate">
        {[...turns].reverse().map((tn) => (
          <option key={tn.id} value={tn.id}>
            {t(tn.streaming ? "turnOptionLive" : "turnOption", { name: tn.prompt ? tn.prompt.slice(0, 48) : t("turn", { index: tn.index }), count: tn.frames.length })}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Step back, play, step forward, one slim scrubber, and "Live" to jump back to what Vixi is doing now. */
function Transport({ count, index, playing, streaming, live, onPlay, onStep, onSeek, onLive }: {
  count: number; index: number; playing: boolean; streaming: boolean; live: boolean;
  onPlay: () => void; onStep: (d: number) => void; onSeek: (i: number) => void; onLive: () => void;
}) {
  const t = useT("app.workspace.browser");
  const atEnd = index >= count - 1;
  const playLabel = playing ? t("pause") : atEnd ? t("replay") : t("play");
  return (
    <div className="flex items-center gap-0.5">
      <button type="button" className="icon-btn icon-btn-sm" aria-label={t("previous")} title={t("previous")} disabled={index <= 0} onClick={() => onStep(-1)}><Glyph name="step-back" size={16} /></button>
      <button type="button" className="icon-btn" aria-label={playLabel} title={playLabel} onClick={onPlay}>
        <Glyph key={playing ? "pause" : atEnd ? "replay" : "play"} name={playing ? "pause" : atEnd ? "replay" : "play"} size={18} className="vx-pop" />
      </button>
      <button type="button" className="icon-btn icon-btn-sm" aria-label={t("next")} title={t("next")} disabled={atEnd} onClick={() => onStep(1)}><Glyph name="step-fwd" size={16} /></button>
      <input type="range" min={0} max={Math.max(0, count - 1)} step={1} value={index} aria-label={t("step")} aria-valuetext={t("stepOf", { index: index + 1, total: count })}
        onChange={(e) => onSeek(Number(e.target.value))} className="ws-range mx-2 min-w-0 flex-1"
        style={{ ["--pct" as string]: count > 1 ? `${(index / (count - 1)) * 100}%` : "100%" }} />
      <span className="min-w-9 shrink-0 text-end text-fs-12 tabular-nums text-muted">{index + 1}/{count}</span>
      {streaming && (
        <button type="button" onClick={onLive} aria-pressed={live} className="chip ms-1">
          <span className={cx("dot", live && "ws-live")} aria-hidden />{t("live")}
        </button>
      )}
    </div>
  );
}

function TimelineRow({ active, future, onClick, icon, label, target, status, time }: {
  active: boolean; future: boolean; onClick: () => void; icon: string; label: string; target?: string; status: ToolCall["status"]; time: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    const box = el?.closest(".ws-scroll-area") as HTMLElement | null;
    if (!el || !box) return;
    const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.top < b.top + 8 || r.bottom > b.bottom - 8) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  return (
    <li>
      <button ref={ref} type="button" onClick={onClick} aria-current={active ? "step" : undefined} data-future={(future && !active) || undefined} className="ws-row">
        <span className="tile tile-sm"><Glyph name={icon} size={14} /></span>
        <span className="min-w-0 flex-1 truncate">
          <span className={cx(active && "font-medium")}>{label}</span>{target && <span className="text-muted"> {target}</span>}
        </span>
        <span className="shrink-0 text-fs-12 tabular-nums text-faint-text">{time}</span>
        <span className="flex w-4 shrink-0 justify-center"><StatusMark status={status} size={14} /></span>
      </button>
    </li>
  );
}

/** One call's browser view, frozen at that step (tool panel / pinned snapshot). */
export function BrowserSnapshot({ call, turnCalls }: { call: ToolCall; turnCalls?: ToolCall[] }) {
  const list = turnCalls?.length ? turnCalls : [call];
  const frames = useMemo(() => {
    const all = browserTurns([{ id: "x", role: "assistant", content: "", tools: list, status: "done" }])[0]?.frames ?? [];
    const i = all.findIndex((f) => f.callId === call.id);
    return i >= 0 ? all.slice(0, i + 1) : all;
  }, [list, call.id]);
  if (!frames.length) return null;
  const idx = frames.length - 1;
  const f = frames[idx]!;
  return (
    <div className="space-y-2">
      <BrowserChrome frame={f} label={browserLabel(f.action)} where={f.action.where} live={false} compact />
      <div className="ws-frame">
        <Viewport frames={frames} index={idx} point={cursorPoints(frames)[idx] ?? null} info={frameInfo(f, call)} />
      </div>
    </div>
  );
}
