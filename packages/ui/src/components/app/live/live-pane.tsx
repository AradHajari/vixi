"use client";
// The Live pane (devices-live contract §E3): generalises the cloud browser dock. One vertical list of screens (one per browser tab,
// one per computer Vixi used, plus the cloud browser's tabs), newest activity on top. The newest is open (large, with its steer
// bar); older ones are compact rows that open in place when tapped (one open at a time). Expand to full screen; focus mode (one
// tile large with a strip of the others) is still there for callers that focus; on a narrow pane (phones) one tile per page with
// a picker ordered newest first and swipe. Frames are only requested for the open tile (use-live-pane.ts useWatch).
import { useEffect, useLayoutEffect, useRef, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import type { ScreenDevice } from "@hermes/protocol";
import type { DockTab } from "../../../lib/browser-dock";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { BrowserDock } from "../browser-dock";
import { Glyph } from "../workspace/glyphs";
import { useBackClose } from "../../../lib/back-stack";
import { trapTab } from "../../../lib/focus-trap";
import { ScreenTile } from "./screen-tile";
import { ScreenRow } from "./screen-row";
import { devKey, keyId, tabKey, type LiveKey, type LivePaneState } from "./use-live-pane";
import type { FrameStore } from "./use-screens";
import { OsGlyph } from "./os-glyph";
import { expandedScreen, isBrowserScreen, liveScreens } from "../../../lib/devices-ui";
import "./live.css";

export type BrowserDockProps = ComponentProps<typeof BrowserDock>;
/** Ask the composer's device menu to open (empty state CTA). */
import { OPEN_DEVICE_PICKER } from "./events";
export { OPEN_DEVICE_PICKER };

/** Below this pane width the pager layout takes over. */
const PAGER_MAX = 600;
/** Up to this many screens the phone picker is a segmented control; beyond it, a row of chips that scrolls. */
const PICKER_SEG_MAX = 3;

function host(url: string): string { try { return new URL(url).host.replace(/^www\./, "") || url; } catch { return url; } }

/** A cloud browser tab as a tile (its last frame; the focused view is the full interactive dock). */
function BrowserTile({ tab, dock, onOpen, size }: { tab: DockTab; dock: BrowserDockProps; onOpen?: () => void; size: "grid" | "strip" }) {
  const t = useT("app.live");
  const tb = useT("app.browser");
  const f = dock.frames[tab.id];
  // The instance's `busy` lapses a few seconds after each action; while the browser turn runs (the model thinking between steps) the tile is still live.
  const live = !tab.closed && !tab.handoff && (tab.busy || dock.streaming);
  const title = tab.title || host(tab.url) || t("browserFallback");
  return (
    <section className="lv-tile" data-testid="browser-tile" data-state={live ? "live" : "idle"} data-clickable="" aria-label={title}>
      <button type="button" className="lv-tile-btn" onClick={onOpen} aria-label={t("focus", { name: title })}>
        <div className="lv-tile-bar">
          <Glyph name="globe" size={16} className="text-muted" />
          <span className="lv-tile-name" title={tab.url}>{title}</span>
          {tab.handoff ? <span className="lv-badge is-warn" title={tb("needsYou")} aria-label={tb("needsYou")}>!</span>
            : <span className={cx("lv-badge", live ? "is-live" : "is-idle")}>{live ? t("live") : t("idle")}</span>}
        </div>
        <div className="lv-frame" data-plain={f ? undefined : ""} style={{ aspectRatio: f ? `${f.w} / ${f.h}` : "16 / 10" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {f ? <img src={`data:image/jpeg;base64,${f.data}`} alt="" draggable={false} />
            : <div className="lv-frame-ph"><span className={cx(size === "strip" && "hidden")}>{t("cloudBrowser")} · {host(tab.url)}</span></div>}
          {size === "grid" && <div className="lv-activity"><Glyph name={tab.handoff ? "alert" : "globe"} size={13} className="shrink-0" /><span>{tab.handoff ? tb("needsYou") : host(tab.url)}</span></div>}
        </div>
      </button>
    </section>
  );
}

function EmptyLive({ connected = false }: { connected?: boolean }) {
  const t = useT("app.live");
  // A connected computer with nothing running: nothing to watch (its desktop is never shown for its own sake); no "connect" prompt.
  if (connected) return <div className="lv-empty" data-testid="live-empty"><p className="lv-empty-title">{t("empty.idleTitle")}</p><p className="lv-empty-body">{t("empty.idleBody")}</p></div>;
  return (
    <div className="lv-empty" data-testid="live-empty">
      <div className="lv-empty-art" aria-hidden>
        <span style={{ inset: "14px 22px 0 0", opacity: 0.6 }} />
        <span style={{ inset: "0 0 14px 22px", display: "grid", placeItems: "center" }}>
          <svg width="18" height="22" viewBox="0 0 24 30"><path d="M3.6 3.1c-1.1-.4-2.1.6-1.7 1.7l6.5 19c.4 1.1 1.9 1.1 2.3 0l3.1-8.2 8.2-3.1c1.1-.4 1.1-1.9 0-2.3L3.6 3.1Z" fill="var(--accent)" stroke="white" strokeWidth="1.8" /></svg>
        </span>
      </div>
      <p className="lv-empty-title">{t("empty.title")}</p>
      <p className="lv-empty-body">{t("empty.body")}</p>
      <button type="button" className="btn btn-secondary mt-5" data-testid="live-connect" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_DEVICE_PICKER))}>{t("empty.cta")}</button>
    </div>
  );
}

export function LivePane({ devices: allDevices, store, placeholders, browser, state, watched }: {
  devices: ScreenDevice[]; store: FrameStore;
  /** Device ids drawn before the screens view listed them (it is still loading): their tiles only say "Connecting…". */
  placeholders?: ReadonlySet<string>;
  /** The cloud browser dock while it has tabs (or is starting), else null. */
  browser: BrowserDockProps | null;
  state: LivePaneState;
  watched: string[];
}) {
  const t = useT("app.live");
  const root = useRef<HTMLDivElement>(null);
  const tabs = browser?.tabs ?? [];
  const { focus, setFocus, full, setFull, pager, setPager, page, setPage, expanded, setExpanded } = state;
  // Every browser tab, and every computer Vixi used lately (or you opened), newest activity on top. The order is the UI's own:
  // the running step first, then the latest activity, ties by name.
  const devices = liveScreens(allDevices, {
    now: Date.now(),
    has: (id) => !!store.get(id),          // a computer Vixi used keeps its tile with the last picture it sent
  });
  const keys: LiveKey[] = [...devices.map((d) => devKey(d.deviceId)), ...tabs.map((x) => tabKey(x.id))];
  const keyStr = keys.join(",");
  const openId = expandedScreen(devices.map((d) => d.deviceId), expanded?.startsWith("d:") ? keyId(expanded) : null);
  const openKey = openId ? devKey(openId) : null;
  const fullFromList = useRef(false);
  const watchedSet = new Set(watched);

  // Narrow pane → pager (measured, so the desktop column and the phone sheet both get it right).
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // The desktop dock is a column (narrow by design): it keeps the grid. The phone/tablet sheet pages when narrow.
    const desktop = () => window.matchMedia?.("(min-width: 1024px)").matches === true;
    const ro = new ResizeObserver(([e]) => { if (e) setPager(!desktop() && e.contentRect.width > 0 && e.contentRect.width < PAGER_MAX); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [setPager]);

  // A focus on something that went away goes back to the grid.
  useEffect(() => {
    if (focus && !keys.includes(focus)) setFocus(null);
    if (page && !keys.includes(page)) setPage(keys[0] ?? null);
  }, [keyStr]); // eslint-disable-line react-hooks/exhaustive-deps

  // A focused browser tab is the full interactive dock with that tab in front.
  const focusTab = focus?.startsWith("t:") ? keyId(focus) : null;
  useEffect(() => { if (focusTab) browser?.onPick(focusTab); }, [focusTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (k: LiveKey) => {
    const id = keyId(k);
    if (k.startsWith("d:")) return devices.find((d) => d.deviceId === id)?.name ?? "";
    const tb = tabs.find((x) => x.id === id);
    return tb ? tb.title || host(tb.url) : "";
  };

  const tile = (k: LiveKey, size: "grid" | "focus" | "strip" | "full", onOpen?: () => void, actions?: React.ReactNode) => {
    const id = keyId(k);
    if (k.startsWith("d:")) {
      const d = devices.find((x) => x.deviceId === id);
      return d ? <ScreenTile key={k} device={d} store={store} size={size} watched={watchedSet.has(id)} placeholder={placeholders?.has(id)} onOpen={onOpen} actions={actions} /> : null;
    }
    const tb = tabs.find((x) => x.id === id);
    if (!tb || !browser) return null;
    if (size === "focus" || size === "full") return <div key={k} className="lv-dock"><BrowserDock {...browser} /></div>;
    return <BrowserTile key={k} tab={tb} dock={browser} onOpen={onOpen} size={size === "strip" ? "strip" : "grid"} />;
  };

  const expandBtn = (k: LiveKey, fromList = false) => (
    <button type="button" className="icon-btn icon-btn-sm" aria-label={t("fullscreen")} title={t("fullscreen")} data-testid="live-fullscreen"
      onClick={(e) => { e.stopPropagation(); fullFromList.current = fromList; setFocus(k); setFull(true); }}>
      <ExpandGlyph />
    </button>
  );

  const row = (k: LiveKey) => {
    const id = keyId(k);
    const d = devices.find((x) => x.deviceId === id);
    return d ? <ScreenRow key={k} device={d} store={store} placeholder={placeholders?.has(id)} onOpen={() => {
      setExpanded(k);
      // the opened tile may be below the fold: bring it into view once it has rendered
      requestAnimationFrame(() => [...(root.current?.querySelectorAll<HTMLElement>("[data-testid=screen-tile]") ?? [])].find((el) => el.dataset.device === id)
        ?.scrollIntoView?.({ block: "nearest", behavior: matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
    }} /> : null;
  };

  const header = (
    <div className="lv-bar">
      {focus && !pager ? (
        <button type="button" className="icon-btn -ms-2" aria-label={t("allScreens")} title={t("allScreens")} onClick={() => setFocus(null)} data-testid="live-back">
          <Glyph name="grid" size={16} />
        </button>
      ) : null}
      <span className="lv-bar-title">
        <span>{focus && !pager ? nameOf(focus) : t("title")}</span>
        {!focus && keys.length > 0 && <span className="lv-bar-count">{t("count", { count: keys.length })}</span>}
      </span>
      {focus && !pager && expandBtn(focus)}
    </div>
  );

  let body: React.ReactNode;
  if (!keys.length) body = browser?.starting ? <div className="p-3"><BrowserDock {...browser} /></div> : <EmptyLive connected={allDevices.some((d) => d.online)} />;
  else if (pager) body = <Pager keys={keys} page={page && keys.includes(page) ? page : keys[0]!} setPage={setPage} nameOf={nameOf} devices={devices} render={(k) => tile(k, "focus", undefined, k.startsWith("d:") ? expandBtn(k) : undefined)} />;
  else if (focus) {
    body = (
      <div className="lv-focus" data-testid="live-focus" key={focus}>
        {tile(focus, "focus", undefined, focus.startsWith("d:") ? undefined : undefined)}
        {keys.length > 1 && (
          <div className="lv-strip" role="list" aria-label={t("allScreens")}>
            {keys.filter((k) => k !== focus).map((k) => <div role="listitem" key={k} className="contents">{tile(k, "strip", () => setFocus(k))}</div>)}
          </div>
        )}
      </div>
    );
  } else {
    body = (
      <div className="lv-list" data-n={keys.length} data-testid="live-list" role="list" aria-label={t("paneLabel")}>
        {keys.map((k) => (
          <div role="listitem" key={k} className="contents">
            {k.startsWith("t:") ? tile(k, "grid", () => setFocus(k))
              : k === openKey ? tile(k, "focus", undefined, expandBtn(k, true))
              : row(k)}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div ref={root} className="lv-pane" role="region" aria-label={t("paneLabel")} data-testid="live-pane" data-layout={!keys.length ? "empty" : pager ? "pager" : focus ? "focus" : "list"}>
      {/* The pager's segmented picker names every screen; the phone sheet already says "Live" twice above it. */}
      {!(pager && keys.length) && header}
      {body}
      {full && focus && <FullScreen name={nameOf(focus)} k={focus} keys={keys} nameOf={nameOf} devices={devices} onPick={(k) => setFocus(k)} onClose={() => { setFull(false); if (fullFromList.current) { fullFromList.current = false; setExpanded(focus); setFocus(null); } }}>{tile(focus, "full")}</FullScreen>}
    </div>
  );
}

function ExpandGlyph() {
  return <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" /></svg>;
}

function SegLabel({ k, devices, name }: { k: LiveKey; devices: ScreenDevice[]; name: string }) {
  const d = k.startsWith("d:") ? devices.find((x) => x.deviceId === keyId(k)) : null;
  const live = d?.activity?.state === "running";
  return (
    <>
      {d && !isBrowserScreen(d) ? <OsGlyph os={d.os} className="size-3.5" /> : <Glyph name="globe" size={14} />}
      <span className="max-w-[9rem] truncate">{name}</span>
      {live && <span className="lv-dot is-live" aria-hidden />}
    </>
  );
}

/** Phones: segmented picker + one swipeable page per tile; only the page shown gets frames. */
function Pager({ keys, page, setPage, nameOf, devices, render }: {
  keys: LiveKey[]; page: LiveKey; setPage: (k: LiveKey) => void; nameOf: (k: LiveKey) => string; devices: ScreenDevice[]; render: (k: LiveKey) => React.ReactNode;
}) {
  const t = useT("app.live");
  const strip = useRef<HTMLDivElement>(null);
  const idx = Math.max(0, keys.indexOf(page));
  const fromScroll = useRef(false);
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => { chips.current?.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [page]);
  // Segment tap → scroll the page into view (a swipe sets the page from the scroll position instead).
  useEffect(() => {
    if (fromScroll.current) { fromScroll.current = false; return; }
    const el = strip.current;
    if (el) el.scrollTo({ left: idx * el.clientWidth * (document.documentElement.dir === "rtl" ? -1 : 1), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [idx]);
  const onScroll = () => {
    const el = strip.current;
    if (!el || !el.clientWidth) return;
    const i = Math.round(Math.abs(el.scrollLeft) / el.clientWidth);
    const k = keys[i];
    if (k && k !== page) { fromScroll.current = true; setPage(k); }
  };
  return (
    <div data-testid="live-pager">
      {keys.length > PICKER_SEG_MAX && (
        <div ref={chips} className="lv-pager-chips" role="tablist" aria-label={t("allScreens")}>
          {keys.map((k) => (
            <button key={k} type="button" role="tab" className="chip" data-on={k === page ? "true" : undefined} aria-selected={k === page} aria-label={t("pick", { name: nameOf(k) })} onClick={() => setPage(k)}>
              <SegLabel k={k} devices={devices} name={nameOf(k)} />
            </button>
          ))}
        </div>
      )}
      {keys.length > 1 && keys.length <= PICKER_SEG_MAX && (
        <div className="seg lv-pager-seg" role="tablist" aria-label={t("allScreens")} style={{ ["--n" as string]: keys.length, ["--i" as string]: idx }}>
          <span aria-hidden className="seg-thumb" />
          {keys.map((k) => (
            <button key={k} type="button" role="tab" className="seg-opt" aria-selected={k === page} aria-label={t("pick", { name: nameOf(k) })} onClick={() => setPage(k)}>
              <SegLabel k={k} devices={devices} name={nameOf(k)} />
            </button>
          ))}
        </div>
      )}
      <div ref={strip} className="lv-pager" onScroll={onScroll}>
        {keys.map((k) => <div key={k} role="tabpanel" aria-hidden={k !== page || undefined}>{render(k)}</div>)}
      </div>
      {keys.length > 1 && <div className="lv-dots" aria-hidden>{keys.map((k) => <span key={k} data-on={k === page || undefined} />)}</div>}
    </div>
  );
}

function FullScreen({ name, k, keys, nameOf, devices, onPick, onClose, children }: {
  name: string; k: LiveKey; keys: LiveKey[]; nameOf: (k: LiveKey) => string; devices: ScreenDevice[]; onPick: (k: LiveKey) => void; onClose: () => void; children: React.ReactNode;
}) {
  const t = useT("app.live");
  const box = useRef<HTMLDivElement>(null);
  useBackClose(true, onClose);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      // Modal: Tab cycles through this dialog's own controls and never reaches the page behind it.
      if (box.current) trapTab(box.current, e);
    };
    window.addEventListener("keydown", onKey, true);
    box.current?.focus({ preventScroll: true });
    // Focus that leaves anyway (a click on the page behind, a control that unmounted) comes back.
    const onFocus = (e: FocusEvent) => { const b = box.current; if (b && e.target instanceof Node && !b.contains(e.target)) b.focus({ preventScroll: true }); };
    document.addEventListener("focusin", onFocus);
    return () => { window.removeEventListener("keydown", onKey, true); document.removeEventListener("focusin", onFocus); if (prev?.isConnected) prev.focus({ preventScroll: true }); };
  }, [onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div ref={box} className="lv-full" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} data-testid="live-full">
      <div className="lv-bar">
        <span className="lv-bar-title"><span>{name}</span></span>
        {keys.length > 1 && (
          <div className="lv-full-others">
            {keys.filter((x) => x !== k).map((x) => (
              <button key={x} type="button" className="chip" onClick={() => onPick(x)}>
                <SegLabel k={x} devices={devices} name={nameOf(x)} />
              </button>
            ))}
          </div>
        )}
        <button type="button" className="icon-btn" aria-label={t("exitFullscreen")} title={t("exitFullscreen")} onClick={onClose} data-testid="live-exit-full">
          <Glyph name="x" size={16} />
        </button>
      </div>
      <div className="lv-full-stage">{children}</div>
    </div>,
    document.body,
  );
}
