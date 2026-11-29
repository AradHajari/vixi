"use client";
// Tool result renderers shared by the activity, tool and browser panels: terminal, search hits, JSON, images.
import { shotSrc } from "../../../lib/image-src";
import { useState } from "react";
import { useT } from "../../i18n/provider";
import { browserAction, browserFrames, formatDuration, hostOf, searchResults, terminalOutput, type ToolCall } from "@hermes/client";
import { describeToolText as describeTool } from "../../../lib/tool-text";
import { Glyph, Spin, cx } from "./glyphs";
import { abbreviate } from "./model";
import { ComputerStep } from "../chat/tool-details";
import { useFileMeta } from "../files-ui";

export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function CopyButton({ text, label, className }: { text: string | (() => string); label?: string; className?: string }) {
  const tc = useT("app.common");
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={cx("btn btn-ghost btn-sm", className)}
      onClick={async () => { if (await copy(typeof text === "function" ? text() : text)) { setDone(true); setTimeout(() => setDone(false), 1400); } }}>
      <Glyph key={done ? "check" : "copy"} name={done ? "check" : "copy"} size={14} className="vx-pop" />
      <span key={done ? "done" : "idle"} className="vx-fade">{done ? tc("copied") : (label ?? tc("copy"))}</span>
    </button>
  );
}

/** A letter tile for a site. No third-party favicon request is made (it would tell Google every host the agent browses). */
export function SiteTile({ host, size = 16, className }: { host?: string; size?: number; className?: string }) {
  const h = (host ?? "").replace(/^www\./, "");
  const letter = (h.split(".").find((p) => p && !["m", "app", "accounts"].includes(p)) ?? h)[0]?.toUpperCase() ?? "•";
  return (
    <span aria-hidden className={cx("tile font-semibold text-muted", className)} style={{ width: size, height: size, borderRadius: "var(--r-xs)", fontSize: Math.max(10, Math.round(size * 0.56)) }}>
      {letter}
    </span>
  );
}

/** Running / done / failed; a call the user stopped (`stopped`) gets a calm muted mark, as in the chat's tool rows. */
export function StatusMark({ status, stopped, size = 14 }: { status: ToolCall["status"]; stopped?: boolean; size?: number }) {
  const t = useT("app.workspace.details");
  const tt = useT("app.chat.tools");
  if (status === "running") return <Spin size={size} className="text-accent" />;
  if (status === "failed" && stopped) return <span className="inline-flex text-muted" aria-label={tt("stopped")}><Glyph name="alert" size={size} /></span>;
  if (status === "failed") return <span className="inline-flex text-danger" aria-label={t("failed")}><Glyph name="alert" size={size} /></span>;
  return <span className="inline-flex text-success" aria-label={t("done")}><Glyph name="check" size={size} strokeWidth={2.2} /></span>;
}

/** Label + target for a call. Browser clicks get the element's label (from the page snapshot) or Hermes' preview. */
export const callLabel = (c: ToolCall, elementLabel?: string) => {
  const d = describeTool(c.name, c.args, c.preview);
  let target = d.target;
  const ba = browserAction(c.name, c.args);
  const kind = ba?.kind;
  // Scripts (browser_exec) already say what they do in their preview, which is the label itself.
  if (!ba?.script && (kind === "click" || kind === "select")) {
    const p = c.preview?.trim();
    target = elementLabel ?? target ?? (p ? `“${p.length > 36 ? p.slice(0, 35) + "…" : p}”` : undefined);
  }
  return { ...d, target, label: c.status === "running" ? d.running : d.done };
};

/**
 * callLabel for a step shown in the workspace: a stored file (`hermes-file:<id>`) is named from its metadata, never by id
 * ("a file" until the cached metadata arrives). Same rule as the chat row; `call` may be missing (a gone panel).
 */
export function useCallLabel(c: ToolCall | undefined, elementLabel?: string) {
  const fileId = c ? describeTool(c.name, c.args, c.preview).fileId : undefined;
  const file = useFileMeta(fileId);
  if (!c) return null;
  const d = callLabel(c, elementLabel);
  return file?.name ? { ...d, target: file.name } : d;
}

/** Element labels for the browser clicks of a turn (callId → "button “Search”"). */
export function elementLabels(calls: ToolCall[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const f of browserFrames(calls)) if (f.action.ref && f.target) m.set(f.callId, f.target);
  return m;
}

export const callDuration = (c: ToolCall) => (c.startedAt && c.endedAt ? formatDuration(c.endedAt - c.startedAt) : "");

/* ---------------- JSON ---------------- */

function JsonNode({ k, v, depth }: { k?: string; v: unknown; depth: number }) {
  const t = useT("app.workspace.details");
  const [open, setOpen] = useState(depth < 2);
  const key = k !== undefined ? <span className="text-muted">{k}<span className="text-faint-text">: </span></span> : null;
  if (v === null || typeof v !== "object") {
    const tone = typeof v === "string" ? "ws-j-str" : typeof v === "number" ? "ws-j-num" : "ws-j-lit";
    const text = typeof v === "string" ? `"${abbreviate(v)}"` : String(v);
    return <div className="ws-j-row">{key}<span className={tone}>{text}</span></div>;
  }
  const arr = Array.isArray(v);
  const entries = arr ? (v as unknown[]).map((x, i) => [String(i), x] as const) : Object.entries(v as Record<string, unknown>);
  const [o, c] = arr ? ["[", "]"] : ["{", "}"];
  if (!entries.length) return <div className="ws-j-row">{key}<span className="text-faint-text">{o}{c}</span></div>;
  return (
    <div>
      <button type="button" className="ws-j-row ws-j-toggle" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
        <Glyph name="chevron" size={10} strokeWidth={2.4} className={cx("ws-j-chev", open && "rotate-90")} />
        {key}<span className="text-faint-text">{o}{!open && <> {arr ? t("itemCount", { count: entries.length }) : t("keyCount", { count: entries.length })} {c}</>}</span>
      </button>
      {open && (
        <div className="ws-j-children">
          {entries.slice(0, 200).map(([ek, ev]) => <JsonNode key={ek} k={arr ? undefined : ek} v={ev} depth={depth + 1} />)}
          {entries.length > 200 && <div className="ws-j-row text-faint-text">{t("more", { count: entries.length - 200 })}</div>}
          <div className="ws-j-row text-faint-text">{c}</div>
        </div>
      )}
    </div>
  );
}

export function JsonView({ value, label }: { value: unknown; label?: string }) {
  return (
    <div className="ws-json">
      {label && <p className="ws-eyebrow mb-1.5">{label}</p>}
      <div className="font-mono text-fs-12 leading-[1.6]"><JsonNode v={value} depth={0} /></div>
    </div>
  );
}

/* ---------------- terminal ---------------- */

export function Terminal({ call }: { call: ToolCall }) {
  const t = useT("app.workspace.details");
  const out = terminalOutput(call.result);
  const cmd = String(call.args?.command ?? call.args?.cmd ?? call.preview ?? "");
  const node = typeof call.args?.node === "string" ? call.args.node : null;
  const exit = out?.exitCode;
  const dur = out?.durationMs != null ? formatDuration(out.durationMs) : callDuration(call);
  return (
    <div className="ws-term overflow-hidden">
      <div className="flex h-9 items-center gap-2 ps-3.5 pe-1 text-fs-12 text-white/55">
        <Glyph name="terminal" size={14} />
        <span className="truncate">{[node, out?.cwd].filter(Boolean).join(" · ") || t("terminal")}</span>
        <span className="ml-auto flex items-center gap-2">
          {call.status === "running" ? <Spin size={11} /> : exit != null && (
            <span className={cx("badge font-mono", exit === 0 ? "!bg-white/10 !text-[#5fe3b0]" : "!bg-[#ff6369]/15 !text-[#ff8a8f]")}>{t("exit", { code: exit })}</span>
          )}
          {dur && <span>{dur}</span>}
          <CopyButton text={() => [`$ ${cmd}`, out?.stdout, out?.stderr].filter(Boolean).join("\n")} />
        </span>
      </div>
      <pre className="ws-term-pre max-h-[340px] overflow-auto whitespace-pre px-3.5 pb-3 pt-1 font-mono text-fs-12 leading-[1.65]">
        <span className="text-[#8b7cff]">$ </span>{cmd}{"\n"}
        {out?.stdout && <span>{out.stdout.replace(/\n$/, "")}</span>}
        {out?.stderr && <span className="text-[#ff8a8f]">{"\n"}{out.stderr.replace(/\n$/, "")}</span>}
        {call.status === "running" && <span className="ws-caret" />}
      </pre>
    </div>
  );
}

/* ---------------- search ---------------- */

export function SearchHits({ call }: { call: ToolCall }) {
  const hits = searchResults(call.result);
  const q = String(call.args?.query ?? call.args?.q ?? "");
  if (!hits.length) return <JsonFallback call={call} />;
  return (
    <div>
      {q && <p className="mb-2 flex items-center gap-1.5 text-fs-13 text-muted"><Glyph name="search" size={14} /> {q}</p>}
      <ul className="vx-stagger -mx-2">
        {hits.map((h, i) => {
          const host = hostOf(h.url);
          return (
            <li key={h.url + i}>
              <a href={h.url} target="_blank" rel="noopener noreferrer" className="ws-row !items-start">
                <SiteTile host={host} size={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{h.title}</span>
                  <span className="block truncate text-fs-12 text-muted">{host}</span>
                  {h.snippet && <span className="mt-0.5 line-clamp-2 block text-fs-13 leading-[1.5] text-muted">{h.snippet}</span>}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------------- fallback ---------------- */

export function JsonFallback({ call }: { call: ToolCall }) {
  const t = useT("app.workspace.details");
  const r = call.result;
  const hasArgs = call.args && Object.keys(call.args).length > 0;
  return (
    <div className="space-y-3">
      {hasArgs && <JsonView label={t("input")} value={call.args} />}
      {r?.json !== undefined ? <JsonView label={t("result")} value={r.json} />
        : r?.text ? <div><p className="ws-eyebrow mb-1.5">{t("result")}</p><pre className="ws-json max-h-[280px] overflow-auto whitespace-pre-wrap break-words font-mono text-fs-12 leading-[1.6]">{r.text}</pre></div>
        : call.status === "running" ? <p className="flex items-center gap-2 text-fs-13 text-muted"><Spin size={12} /> {t("waiting")}</p>
        : !hasArgs ? <p className="text-fs-13 text-muted">{t("noDetails")}</p> : null}
      {call.error && <p className="rounded-[12px] bg-danger-soft px-3 py-2 text-fs-13 text-danger-text">{call.error}</p>}
    </div>
  );
}

export function ResultImages({ call }: { call: ToolCall }) {
  const imgs = call.result?.images ?? [];
  if (!imgs.length) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      {imgs.map((src) => shotSrc(src)).filter((s): s is string => !!s).slice(-4).map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={i} src={src} alt="" className="aspect-[16/10] w-full rounded-[12px] border border-border object-cover object-top" />
      ))}
    </div>
  );
}

/**
 * The best detail for a call (not browser: the browser panel has its own view). A computer step with a stored
 * screenshot uses the chat's computer frame (`turnCalls` lets its viewer walk the turn's other screenshots).
 */
export function ToolDetail({ call, turnCalls }: { call: ToolCall; turnCalls?: ToolCall[] }) {
  const d = describeTool(call.name, call.args, call.preview);
  if (call.name === "computer_use" && call.result?.screenshotFile) {
    return (
      <div className="space-y-3">
        <ComputerStep call={call} turnCalls={turnCalls} />
        <JsonFallback call={call} />
      </div>
    );
  }
  if (d.category === "terminal" && (terminalOutput(call.result) || call.status === "running")) return <Terminal call={call} />;
  if (d.category === "search" && call.name.includes("web_search")) return <SearchHits call={call} />;
  return (
    <div className="space-y-3">
      <ResultImages call={call} />
      <JsonFallback call={call} />
    </div>
  );
}

export function callJson(c: ToolCall): string {
  const r = c.result;
  const clean = (v: unknown): unknown => (typeof v === "string" ? abbreviate(v, 100_000) : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
  return JSON.stringify(clean({ tool: c.name, input: c.args, result: r?.json ?? r?.text, error: c.error }), null, 2);
}
