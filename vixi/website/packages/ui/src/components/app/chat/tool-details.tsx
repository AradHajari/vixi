"use client";
// Per-category detail renderers for one tool call (expanded from its row in a ToolGroup).
import { shotSrc } from "../../../lib/image-src";
import { useMemo, useState, type ReactNode } from "react";
import { browserFrames, computerShots, formatDuration, searchResults, terminalOutput, type BrowserFrame, type ToolCall } from "@hermes/client";
import { describeToolText as describeTool, browserLabelText as browserLabel } from "../../../lib/tool-text";
import { callLabel, hostname, faviconUrl, prettyJson } from "../../../lib/chat-ui";
import Link from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { copyText, cx } from "../../ui";
import { ImageViewer, useFileUrl, useResolvedShots } from "../files-ui";
import { ToolGlyph, UiGlyph } from "./tool-icons";
import { lazyPart } from "../../lazy-part";
const TimeToolDetail = lazyPart(async () => (await import("./time")).TimeToolDetail, null);

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/* ---------------- shared bits ---------------- */

/** Copy with a check morph. Icon only (`.icon-btn-sm`, "Copied" in its label); `withLabel`: a small ghost button with the word. */
export function CopyChip({ text, label, className, withLabel, testid }: { text: string | (() => string | Promise<string>); label?: string; className?: string; withLabel?: boolean; reveal?: boolean; testid?: string }) {
  const tc = useT("app.common");
  label ??= tc("copy");
  const [done, setDone] = useState(false);
  return (
    <button
      type="button" className={cx(withLabel ? "btn btn-ghost btn-sm" : "icon-btn icon-btn-sm", className)} aria-label={done ? tc("copied") : label} title={done ? tc("copied") : label} data-done={done || undefined} data-testid={testid}
      onClick={async (e) => { e.stopPropagation(); if (await copyText(await (typeof text === "function" ? text() : text))) { setDone(true); setTimeout(() => setDone(false), 1400); } }}
    >
      <span className="ct-swap">
        <UiGlyph name="copy" className="size-4" />
        <UiGlyph name="check" className="size-4" strokeWidth={2} />
      </span>
      {withLabel && <span>{done ? tc("copied") : label}</span>}
    </button>
  );
}

/** Site favicon with a letter tile fallback (blocked or missing icons). */
export function Favicon({ url, size = 16, className }: { url: string; size?: number; className?: string }) {
  const [bad, setBad] = useState(false);
  const src = faviconUrl(url);
  const host = hostname(url);
  if (!src || bad) {
    return (
      <span aria-hidden className={cx("ct-fav", className)}
        style={{ width: size, height: size, fontSize: size * 0.56 }}>{host[0] ?? "·"}</span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} className={cx("shrink-0 rounded-[6px]", className)} style={{ width: size, height: size }} />;
}

/** JSON with light syntax colouring; long values fold to 14 lines with "Show all". */
export function JsonView({ value, label }: { value: unknown; label?: string }) {
  const t = useT("app.chat.details");
  const text = useMemo(() => (typeof value === "string" ? value : prettyJson(value)), [value]);
  const lines = text.split("\n").length;
  const [all, setAll] = useState(false);
  const long = lines > 14;
  return (
    <div className="min-w-0 overflow-hidden rounded-[14px] bg-surface-2">
      {label && (
        <div className="ct-json-head">
          <span>{label}</span>
          {long && <span className="font-normal text-faint-text">{t("lines", { count: lines })}</span>}
        </div>
      )}
      <div className={cx("relative", long && !all && "max-h-[280px] overflow-hidden")}>
        <pre className="ct-json">{typeof value === "string" ? text : highlight(text)}</pre>
        {long && !all && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface-2 to-transparent" />}
      </div>
      {long && (
        <button type="button" className="ct-json-more" onClick={() => setAll((v) => !v)} aria-expanded={all}>
          {all ? t("showLess") : t("showAll")}
        </button>
      )}
    </div>
  );
}

function highlight(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    if (m[1]) out.push(<span key={i++} className={m[2] ? "k" : "s"}>{m[1]}</span>, m[2] ?? "");
    else if (m[3]) out.push(<span key={i++} className="b">{m[3]}</span>);
    else out.push(<span key={i++} className="n">{m[4]}</span>);
    last = re.lastIndex;
  }
  out.push(src.slice(last));
  return out;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-fs-14 text-muted">{children}</p>;
}

/* ---------------- browser ---------------- */

const ACTION_VERB: Partial<Record<BrowserFrame["action"]["kind"], string>> = {
  click: "clicked", type: "typedInto", select: "chose", press: "pressed", scroll: "scrolled",
};

/** Mini browser: URL bar, the screenshot at this step (or a page skeleton), and what was acted on. */
export function BrowserMini({ call, turnCalls, live, onOpen }: { call: ToolCall; turnCalls: ToolCall[]; live: boolean; onOpen: () => void }) {
  const t = useT("app.chat.details");
  const frames = useResolvedShots(useMemo(() => browserFrames(turnCalls), [turnCalls]), live);
  const f = frames.find((x) => x.callId === call.id);
  if (!f) return null;
  const url = f.url ?? f.action.url;
  const host = hostname(url);
  let path = "";
  try { if (url) { const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`); path = (u.pathname + u.search).replace(/^\/$/, ""); } } catch { /* not a URL */ }
  const verbKey = ACTION_VERB[f.action.kind];
  const verb = verbKey ? t(`verbs.${verbKey}`) : undefined;
  const typed = f.action.kind === "type" && f.action.text ? f.action.text : null;
  const running = call.status === "running";
  const src = shotSrc(f.image);
  const did = (verb || typed) && (f.target || typed || f.action.direction || f.action.key);
  return (
    <figure className="card ct-frame">
      {/* A finished step with no picture (the stored history keeps none for the user's own browser) shows no placeholder: a skeleton that never fills reads as broken. */}
      {(src || running || live) && <button type="button" className="ct-frame-shot" onClick={onOpen} aria-label={t("openBrowser")} title={t("openBrowser")}>
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={f.title ? t("screenshotOf", { title: f.title }) : t("screenshotPage")} className="vx-fade" loading="lazy" />
        ) : (
          <span className="ct-frame-skel" aria-hidden>
            <span className="ct-skel h-3 w-1/3 rounded-full" />
            <span className="ct-skel h-16 w-full rounded-xl" />
            <span className="ct-skel h-3 w-2/3 rounded-full" />
          </span>
        )}
      </button>}
      <figcaption className="ct-frame-cap" data-bare={!(src || running || live) || undefined}>
        <ToolGlyph name={describeTool(call.name, call.args).icon} />
        <span className="ct-frame-cap-text" title={url}>
          {did ? (
            <>
              {verb}{" "}{typed ? <b>“{typed}”</b> : null}{typed && f.target ? " · " : null}{f.target ? f.target : f.action.direction ?? f.action.key ?? ""}
            </>
          ) : host ? <><b>{host}</b>{path}</> : (f.title ?? browserLabel(f.action))}
        </span>
        {(live || running) && <span className="dot text-accent" style={{ animation: "vx-breathe 1.4s ease-in-out infinite" }} aria-hidden />}
        <button type="button" className="icon-btn icon-btn-sm" onClick={onOpen} aria-label={t("openBrowser")} title={t("openBrowser")}><UiGlyph name="external" /></button>
      </figcaption>
    </figure>
  );
}

/* ---------------- terminal + code ---------------- */

export function TerminalBlock({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const a = call.args ?? {};
  const cmd = str(a.command) ?? str(a.cmd) ?? str(a.code) ?? (call.preview && !/\(…\)$/.test(call.preview) ? call.preview : undefined);
  const out = terminalOutput(call.result);
  const running = call.status === "running";
  const ms = out?.durationMs ?? (call.startedAt && call.endedAt ? call.endedAt - call.startedAt : null);
  const where = str(a.node) ?? (str(obj(call.result?.json)?.node)) ?? (call.name === "node_run" ? t("yourComputer") : t("vixiComputer"));
  const exit = out?.exitCode ?? (call.status === "failed" && !call.stopped ? 1 : null);
  const copy = () => [cmd ? `$ ${cmd}` : "", out?.stdout ?? "", out?.stderr ?? ""].filter(Boolean).join("\n");
  return (
    <div className="term">
      <div className="term-head">
        <span className="term-where">
          <ToolGlyph name="terminal" className="size-4 shrink-0 opacity-70" />
          <span>{where}{out?.cwd ? <span className="term-muted"> · {out.cwd.replace(/^\/Users\/[^/]+/, "~")}</span> : null}</span>
        </span>
        <span className="term-tools">
          {exit !== null && <span className="term-badge" data-tone={exit === 0 ? "ok" : "bad"}>{t("exit", { code: exit })}</span>}
          {ms ? <span className="term-muted tabular-nums">{formatDuration(ms)}</span> : null}
          <CopyChip text={copy} />
        </span>
      </div>
      <div className="term-out">
        <pre>
          {cmd && <><span className="term-muted">$ </span><span className="text-white">{cmd}</span>{"\n"}</>}
          {out?.stdout && <span>{out.stdout.replace(/\n$/, "")}</span>}
          {out?.stderr && <span className="term-err">{(out.stdout ? "\n" : "") + out.stderr.replace(/\n$/, "")}</span>}
          {running && <span className="term-caret" aria-hidden />}
          {!running && !out && !call.error && <span className="term-muted">{t("noOutput")}</span>}
        </pre>
      </div>
    </div>
  );
}

/* ---------------- web ---------------- */

export function SearchList({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const hits = searchResults(call.result);
  if (!hits.length) return call.status === "running" ? <Empty>{t("searching")}</Empty> : <JsonFallback call={call} />;
  return (
    <div className="group">
      {hits.map((h) => (
        <a key={h.url} href={h.url} target="_blank" rel="noopener noreferrer" className="group-row !items-start">
          <Favicon url={h.url} size={20} className="mt-0.5" />
          <span className="min-w-0 flex-1">
            <span className="group-title block truncate">{h.title}</span>
            <span className="block truncate text-fs-13 text-faint-text">{hostname(h.url)}</span>
            {h.snippet && <span className="group-detail mt-0.5 line-clamp-2 block">{h.snippet}</span>}
          </span>
        </a>
      ))}
    </div>
  );
}

export function PageList({ call }: { call: ToolCall }) {
  const j = obj(call.result?.json);
  const raw = (Array.isArray(j?.results) ? j!.results : Array.isArray(j?.data) ? j!.data : j && (j.url || j.title) ? [j] : []) as unknown[];
  const pages = raw.map(obj).filter(Boolean).map((p) => ({ url: str(p!.url) ?? "", title: str(p!.title), text: str(p!.content) ?? str(p!.text) ?? str(p!.markdown) }));
  const urls = (Array.isArray(call.args?.urls) ? call.args!.urls : [call.args?.url]).map(str).filter(Boolean) as string[];
  const list = pages.length ? pages : urls.map((url) => ({ url, title: undefined, text: undefined }));
  if (!list.length) return <JsonFallback call={call} />;
  return (
    <div className="group">
      {list.map((p, i) => (
        <a key={p.url + i} href={p.url || undefined} target="_blank" rel="noopener noreferrer" className="group-row !items-start">
          <Favicon url={p.url} size={20} className="mt-0.5" />
          <span className="min-w-0 flex-1">
            <span className="group-title block truncate">{p.title ?? hostname(p.url)}</span>
            <span className="block truncate text-fs-13 text-faint-text">{hostname(p.url)}</span>
            {p.text && <span className="group-detail mt-0.5 line-clamp-3 block">{p.text}</span>}
          </span>
        </a>
      ))}
    </div>
  );
}

/* ---------------- memory, messages, devices, payments ---------------- */

export function MemoryLines({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const j = obj(call.result?.json);
  const a = call.args ?? {};
  const added = str(a.content) ?? str(a.text) ?? str(a.new_text);
  const raw = (Array.isArray(j?.entries) ? j!.entries : Array.isArray(j?.results) ? j!.results : Array.isArray(j?.memories) ? j!.memories : []) as unknown[];
  const lines = raw.map((x) => (typeof x === "string" ? x : str(obj(x)?.content) ?? str(obj(x)?.text) ?? "")).filter(Boolean);
  if (!added && !lines.length) return call.status === "running" ? <Empty>{t("checkingMemory")}</Empty> : <JsonFallback call={call} />;
  return (
    <div className="flex flex-col gap-2 rounded-[14px] bg-[var(--hover)] p-4">
      <p className="text-fs-13 font-medium text-muted">{added ? t("savedMemory") : t("remembers")}</p>
      <ul className="flex flex-col gap-1">
        {(added ? [added] : lines).map((l, i) => (
          <li key={i} className="flex gap-2 text-fs-14 leading-5"><span aria-hidden className="dot mt-[7px] text-faint" />{l}</li>
        ))}
      </ul>
      <Link href="/app/memory" className="link self-start text-fs-13" data-testid="memory-card-link">{t("seeAll")}</Link>
    </div>
  );
}

export function MessagePreview({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const a = call.args ?? {};
  const to = str(a.to) ?? str(a.chat) ?? str(a.contact) ?? str(a.recipient) ?? str(a.channel);
  const text = str(a.message) ?? str(a.text) ?? str(a.content) ?? str(a.body);
  if (!text && !to) return <JsonFallback call={call} />;
  return (
    <div className="card flex max-w-[480px] flex-col gap-2 p-4">
      {to && <p className="text-fs-13 text-muted">{t.rich("to", { who: <span className="font-medium text-text">{to}</span> })}</p>}
      {text && <p className="whitespace-pre-wrap text-fs-14 leading-5 [overflow-wrap:anywhere]">{text}</p>}
    </div>
  );
}

export function DeviceList({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const j = obj(call.result?.json);
  const nodes = (Array.isArray(j?.nodes) ? j!.nodes : []).map(obj).filter(Boolean) as Array<Record<string, unknown>>;
  if (!nodes.length) return <JsonFallback call={call} />;
  return (
    <ul className="group max-w-[480px]">
      {nodes.map((n, i) => (
        <li key={i} className="group-row !min-h-11">
          <ToolGlyph name="laptop" className="size-[18px] shrink-0 text-muted" />
          <span className="group-title min-w-0 flex-1 truncate">{str(n.name) ?? t("computer")}</span>
          {typeof n.online === "boolean" && (
            <span className={cx("badge", n.online && "badge-success")}><span className="dot" />{n.online ? t("online") : t("offline")}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function PaymentSummary({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const { label, target } = callLabel(call, "done");
  const status = str(obj(call.result?.json)?.status)?.toLowerCase();
  // Plain words only: how it ended and with whom, never the payment's status code or id. A request still waiting for you
  // points at its card.
  const waiting = status === "proposed" || status === "requires_action" || status === "pending";
  return (
    <p className="flex items-center gap-2 text-fs-14 text-muted">
      <ToolGlyph name="card" className="size-4 shrink-0" />
      <span>{[label, target].filter(Boolean).join(" · ")}{waiting ? ` ${t("paymentCard")}` : ""}</span>
    </p>
  );
}

/** media_search: what it found as rows (title, who made it, where from) instead of the raw result. */
export function MediaList({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const j = obj(call.result?.json);
  const list = (Array.isArray(j?.results) ? j!.results : []).map(obj).filter(Boolean).slice(0, 8) as Array<Record<string, unknown>>;
  if (!list.length) return call.status === "running" ? <Empty>{t("searching")}</Empty> : <JsonFallback call={call} />;
  return (
    <ul className="group max-w-[480px]">
      {list.map((r, i) => {
        const title = str(r.title) ?? str(r.name);
        return title ? (
          <li key={str(r.ref) ?? i} className="group-row !items-start">
            <ToolGlyph name="file" className="mt-0.5 size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="group-title block truncate">{title}</span>
              <span className="block truncate text-fs-13 text-faint-text">{[str(r.by), str(r.source)].filter(Boolean).join(" · ")}</span>
            </span>
          </li>
        ) : null;
      })}
    </ul>
  );
}

/* ---------------- files ---------------- */

export function FileDetail({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const a = call.args ?? {};
  const path = str(a.path) ?? str(a.file_path) ?? str(a.file);
  const name = path ? path.split(/[\\/]/).filter(Boolean).pop() : str(a.title) ?? str(a.name);
  const text = call.result?.text ?? str(obj(call.result?.json)?.content);
  const body = str(a.content);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {name && (
        <div className="card flex max-w-[480px] items-center gap-3 px-4 py-3">
          <span className="tile"><ToolGlyph name={describeTool(call.name, call.args).icon} /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-fs-14 font-medium leading-5">{name}</span>
            {path && path !== name && <span className="block truncate font-mono text-fs-12 leading-[18px] text-faint-text">{path}</span>}
          </span>
        </div>
      )}
      {(body ?? text) ? <JsonView value={(body ?? text)!.slice(0, 8000)} label={body ? t("content") : t("result")} /> : !name && <JsonFallback call={call} />}
    </div>
  );
}

/* ---------------- fallback + images ---------------- */

export function JsonFallback({ call }: { call: ToolCall }) {
  const t = useT("app.chat.details");
  const hasArgs = call.args && Object.keys(call.args).length > 0;
  const result = call.result?.json !== undefined ? call.result.json : call.result?.text;
  if (!hasArgs && result === undefined) {
    return <Empty>{call.status === "running" ? t("working") : t("noDetails")}</Empty>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {hasArgs && <JsonView value={call.args} label={t("input")} />}
      {result !== undefined && <JsonView value={result} label={t("result")} />}
    </div>
  );
}

export function ResultImages({ images }: { images: string[] }) {
  const t = useT("app.chat.details");
  const [at, setAt] = useState<number | null>(null);
  if (!images.length) return null;
  const shown = images.slice(0, 6);
  const srcs = shown.map((s) => shotSrc(s));
  const view = srcs.map((s, i) => ({ s, i })).filter((x): x is { s: string; i: number } => !!x.s);
  return (
    <div className="ct-thumbs">
      {shown.map((src, i) => srcs[i] ? (
        <button key={i} type="button" className="ct-thumb" onClick={() => setAt(view.findIndex((v) => v.i === i))} aria-label={t("openScreenshot")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={srcs[i]!} alt="" loading="lazy" className="vx-fade" />
        </button>
      ) : (
        <a key={i} href={src.startsWith("https:") ? src : undefined} target="_blank" rel="noopener noreferrer" className="ct-thumb grid w-40 place-items-center px-3 text-center text-fs-13 text-muted">{t("externalImage")}</a>
      ))}
      {at !== null && at >= 0 && <ImageViewer images={view.map((v) => ({ src: v.s, name: "" }))} index={at} onClose={() => setAt(null)} />}
    </div>
  );
}

/**
 * A computer step (computer_use): the window as it was after the step, in the same rounded frame as the browser view.
 * Click: full screen, with ←/→ through every screenshot of the turn (each fetched only when shown). No stored
 * screenshot (older instance, failed step, nothing captured): the raw result as before.
 */
export function ComputerStep({ call, turnCalls }: { call: ToolCall; turnCalls?: ToolCall[] }) {
  const t = useT("app.chat.details");
  const id = call.result?.screenshotFile;
  const shots = useMemo(() => {
    const all = computerShots(turnCalls ?? []);
    return all.some((s) => s.callId === call.id) || !id ? all : [{ callId: call.id, fileId: id, step: 1 }];
  }, [turnCalls, call.id, id]);
  const [viewing, setViewing] = useState(false);
  if (!id) return <JsonFallback call={call} />;
  const at = Math.max(0, shots.findIndex((s) => s.callId === call.id));
  const where = str(obj(call.result?.json)?.node) ?? t("yourComputer");
  const label = t("screenAfterStep", { n: shots[at]?.step ?? 1 });
  return (
    <figure className="card ct-frame">
      <button type="button" className="ct-frame-shot" aria-label={t("openScreenshot")} title={label} onClick={() => setViewing(true)} data-testid="computer-shot">
        <ComputerShotImage id={id} alt={label} />
      </button>
      <figcaption className="ct-frame-cap">
        <ToolGlyph name="laptop" />
        <span className="ct-frame-cap-text"><b>{where}</b> · {label}</span>
      </figcaption>
      {viewing && (
        <ImageViewer
          images={shots.map((s) => ({ src: "", id: s.fileId, name: t("screenAfterStep", { n: s.step }) }))}
          index={at} onClose={() => setViewing(false)}
        />
      )}
    </figure>
  );
}

function ComputerShotImage({ id, alt }: { id: string; alt: string }) {
  const { url, error } = useFileUrl(id);
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={alt} className="vx-fade !object-contain" />;
  }
  return <span className={cx("absolute inset-0", !error && "ct-skel")} aria-hidden />;
}

/** The detail renderer for a call's category. */
export function ToolDetail({ call, turnCalls, live, onOpenBrowser }: { call: ToolCall; turnCalls: ToolCall[]; live: boolean; onOpenBrowser: () => void }) {
  const d = describeTool(call.name, call.args, call.preview);
  let body: ReactNode;
  const computer = call.name === "computer_use";
  switch (computer ? "computer" : d.category) {
    case "computer": body = <ComputerStep call={call} turnCalls={turnCalls} />; break;
    case "browser": body = <BrowserMini call={call} turnCalls={turnCalls} live={live} onOpen={onOpenBrowser} />; break;
    case "terminal": case "code": body = <TerminalBlock call={call} />; break;
    case "search": body = call.name === "media_search" ? <MediaList call={call} /> : <SearchList call={call} />; break;
    case "web": body = <PageList call={call} />; break;
    case "memory": body = call.name === "memory" ? <MemoryLines call={call} /> : <JsonFallback call={call} />; break;
    case "message": body = <MessagePreview call={call} />; break;
    case "device": body = <DeviceList call={call} />; break;
    case "payment": body = <PaymentSummary call={call} />; break;
    case "file": case "files": body = <FileDetail call={call} />; break;
    case "calendar": case "todo": case "automation": body = <TimeToolDetail call={call} fallback={<JsonFallback call={call} />} />; break;
    default: body = <JsonFallback call={call} />;
  }
  // The browser and computer views draw their own picture; don't show it twice.
  const images = d.category === "browser" || (computer && call.result?.screenshotFile) ? [] : call.result?.images ?? [];
  // 1 px at the end: the step's fold clips what overflows it, and a card draws its edge outside its own box.
  return (
    <div className="flex min-w-0 flex-col gap-2 pe-px">
      {body}
      <ResultImages images={images} />
      {call.error && (
        <p className="ct-fail-note"><UiGlyph name="alert" /><span className="min-w-0 break-words">{call.error}</span></p>
      )}
    </div>
  );
}
