"use client";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { BROWSER_BUSY_CODE, type BrowserFrame, type BrowserView } from "@hermes/protocol";
import { cursorAction, cursorFor, keyToInput, scaleToFrame, tabStatus, userCanDrive, type DockTab } from "../../lib/browser-dock";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { cx, Skeleton, Spinner } from "../ui";
import { useApp } from "./app-root";
import { BrowserCursor } from "./browser-cursor";
import { Icon } from "./icons";

function host(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

/**
 * The docked live browser: a tab strip over one or two framed tabs with Vixi's cursor. Never a popup; the chat keeps its
 * space (beside it on desktop, below it on small screens). A tab the agent handed off takes the user's clicks and keys.
 */
export function BrowserDock({ view, frames, tabs, shown, front, streaming, starting = false, onPick, onDismiss, onDone }: {
  view: BrowserView; frames: Record<string, BrowserFrame>; tabs: DockTab[]; shown: DockTab[]; front: DockTab | null; streaming: boolean;
  /** A cloud browser step is running but its tab has not arrived yet. */
  starting?: boolean;
  onPick: (id: string) => void; onDismiss: (t: DockTab) => void; onDone: (t: DockTab) => void;
}) {
  const t0 = useT("app.browser");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!streaming && !tabs.some((t) => t.loading)) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [streaming, tabs]);

  return (
    <div aria-label={t0("live")} role="region" data-testid="browser-dock" data-tabs={tabs.length} className="flex min-h-full flex-col">
      {tabs.length > 0 && (
        <div className="sticky top-0 z-10 shrink-0 bg-bg px-4 pb-2 pt-1">
          <div role="tablist" aria-label={t0("tabs")} className="ws-tabs flex min-w-0 gap-1 overflow-x-auto">
            {tabs.map((t) => {
              const status = tabStatus(t, streaming);
              const selected = shown.some((s) => s.id === t.id);
              const name = t.title || host(t.url);
              return (
                <div key={t.id} data-testid="browser-tab" data-status={status} data-front={t.id === front?.id} data-on={selected || undefined} className="ws-tab vx-fade">
                  <button type="button" role="tab" aria-selected={selected} onClick={() => onPick(t.id)} className="chip" title={t.url}>
                    {status === "working" ? <Spinner className="size-3.5 text-accent" label={t0("working")} />
                      : status === "waiting" ? <span aria-hidden className="dot text-warn" />
                      : <Icon name="browser" className={cx("size-4", status === "closed" && "opacity-50")} />}
                    <span className="truncate">{name}</span>
                  </button>
                  <span className="ws-tab-acts">
                    <button type="button" aria-label={t0("closeTab", { title: name })} title={t0("closeTab", { title: name })} onClick={() => onDismiss(t)} className="icon-btn icon-btn-sm">
                      <Icon name="x" className="size-3.5" />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 px-4 pb-4 pt-1" data-testid="browser-viewports">
        {shown.length === 0 && (starting
          ? (
            <div className="vx-fade" data-testid="browser-starting" role="status">
              <Skeleton className="h-8 !rounded-[10px]" />
              <Skeleton className="mt-2 aspect-[16/10] !rounded-[12px]" />
              <p className="mt-3 text-center text-fs-13"><span className="vx-sheen">{t0("starting")}</span></p>
            </div>
          )
          : <p className="vx-fade grid h-full place-items-center px-6 text-center text-fs-14 text-muted" data-testid="browser-empty">{t0("empty")}</p>)}
        {shown.map((t) => (
          <Viewport key={t.id} tab={t} frame={frames[t.id]} view={view} streaming={streaming} now={now} onDone={() => onDone(t)} />
        ))}
      </div>
    </div>
  );
}

function Viewport({ tab, frame, view, streaming, now, onDone }: {
  tab: DockTab; frame: BrowserFrame | undefined; view: BrowserView; streaming: boolean; now: number; onDone: () => void;
}) {
  const { client, toast } = useApp();
  const t = useT("app.browser");
  const box = useRef<HTMLDivElement>(null);
  const handoff = tab.handoff;
  const status = tabStatus(tab, streaming);
  const pointer = cursorFor(view, tab, streaming, now);
  const drive = userCanDrive(tab);
  // The instance may refuse a click that raced the agent's next action; the view event frees the tab again, so stay quiet.
  const send = (input: Parameters<typeof client.browserInput>[0]) => {
    client.browserInput(input).catch((e) => { if ((e as { code?: string }).code !== BROWSER_BUSY_CODE) toast(errorMessage(e), "error"); });
  };
  const geometry = (e: { clientX: number; clientY: number }) => {
    const r = box.current?.getBoundingClientRect();
    return r && frame ? scaleToFrame({ offsetX: e.clientX - r.left, offsetY: e.clientY - r.top }, r, frame) : null;
  };
  const onPointer = (e: PointerEvent) => {
    const g = geometry(e);
    if (g && drive) { e.currentTarget instanceof HTMLElement && e.currentTarget.focus(); send({ tab: tab.id, type: "click", x: g.x, y: g.y, w: g.w, h: g.h, button: e.button === 2 ? "right" : "left" }); }
  };
  const onWheel = (e: WheelEvent) => {
    const g = geometry(e);
    if (g && drive) send({ tab: tab.id, type: "scroll", x: g.x, y: g.y, w: g.w, h: g.h, dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) });
  };
  const onKey = (e: KeyboardEvent) => {
    if (!drive) return;
    const input = keyToInput(tab.id, e);
    if (input) { e.preventDefault(); send(input); }
  };

  return (
    <section aria-label={tab.title || host(tab.url)} data-testid="browser-viewport" data-tab={tab.id} data-status={status} className="vx-fade mb-4 last:mb-0">
      <div className="mb-2 flex items-center gap-2">
        <div className="search ws-address select-none" title={tab.url}>
          <Icon name="lock" className="size-3.5" />
          <span className="min-w-0 flex-1 truncate" data-testid="browser-url">{tab.url}</span>
        </div>
        {/* The turn is over but the browser stays a while (docs/BROWSER-VIEW.md "Lifecycle"): the user may drive it. */}
        {status === "finished" && <span className="badge vx-fade shrink-0" data-testid="browser-finished">{t("yours")}</span>}
        {status === "closed" && <span className="badge vx-fade shrink-0" data-testid="browser-closed">{t("closed")}</span>}
        {tab.busy && <span className="badge badge-accent vx-fade shrink-0" data-testid="browser-busy"><span className="dot ws-live" aria-hidden />{t("workingHere")}</span>}
      </div>
      {handoff && (
        <div className="vx-rise mb-2 flex flex-col gap-2 rounded-[12px] bg-warn-soft p-3 @md:flex-row @md:items-center" data-testid="browser-handoff">
          <span className="badge badge-warn w-fit shrink-0"><Icon name="info" className="size-3.5" />{t("needsYou")}</span>
          <p className="min-w-0 flex-1 text-fs-14 leading-snug">{handoff.message}</p>
          <button type="button" className="btn btn-primary btn-sm shrink-0 max-@md:w-full" onClick={onDone}>{t("done")}</button>
        </div>
      )}
      <div ref={box} data-testid="browser-frame" data-interactive={drive} tabIndex={drive ? 0 : -1}
        role={drive ? "application" : undefined} aria-label={drive ? t("pageLabel") : undefined}
        onPointerDown={drive ? onPointer : undefined} onWheel={drive ? onWheel : undefined} onKeyDown={drive ? onKey : undefined}
        style={{ aspectRatio: frame ? `${frame.w} / ${frame.h}` : "16 / 10" }}
        className={cx("ws-frame w-full outline-none transition-[box-shadow,opacity,filter] duration-200 focus-visible:shadow-[var(--focus-ring)]", drive ? "cursor-pointer" : "cursor-default", status === "closed" && "opacity-60 grayscale")}>
        {frame
          // eslint-disable-next-line @next/next/no-img-element -- live pixels pushed over SSE; nothing to optimise or cache
          ? <img src={`data:image/jpeg;base64,${frame.data}`} alt="" draggable={false} className="absolute inset-0 size-full select-none object-fill" />
          : status === "finished" || status === "closed"
            ? <span className="absolute inset-0 grid place-items-center text-fs-13 text-faint-text">{t("noPicture")}</span>
            : <span className="absolute inset-0" role="status" aria-label={t("waiting")}><Skeleton className="size-full !rounded-none" /></span>}
        {pointer && (
          <BrowserCursor pointer={pointer} events={view.pointerEvents.filter((p) => p.tab === tab.id && p.source === "agent")} action={({ Loading: t("action.loading"), Clicking: t("action.clicking"), Moving: t("action.moving") } as Record<string, string>)[cursorAction(pointer, tab)] ?? ""} />
        )}
      </div>
    </section>
  );
}
