"use client";
// Files (/app/files): every file sent to Vixi and every file Vixi made, across all chats. One toolbar (search, filter
// chips, sort, grid/list), date sections of cards or hairline rows, selection with a bulk bar, drop anywhere to upload.
// Search and the filter chips narrow what is loaded instantly, then ask the instance (q, direction, kind) and page
// through every match: each filter is its own view with its own cursor, so older matches are always reachable. Files
// open in the in-app preview; delete has Undo (the instance keeps deleted files an hour).
// The same @vixi/ui route serves web, Capacitor (iOS/Android), Tauri desktop and the Mac app. Styles: files-page.css.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { SESSION_ACTIVITY, formatBytes, type FileInfo } from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useRouter } from "../../platform/router";
import { useLocale, useT } from "../i18n/provider";
import { Empty, Skeleton, Spinner, cx } from "../ui";
import { PageHeader, useApp } from "./app-root";
import { Caret, MenuItem, MenuPopover } from "./chat/permission-menu";
import { downloadFile, forgetFile } from "./file-data";
import { FilePreview } from "./file-preview";
import { DownloadGlyph, FileThumb, useKindLabel } from "./file-thumb";
import {
  FILE_SORTS, QUICK_FILTERS, applyFirstPage, filterFiles, groupByDate, kindOfFile, mergeFiles, quickFilter, serverFilter, sortFiles, statusOf, undoReinsert,
  type FileSort, type QuickFilter, type Section, type ServerFilter,
} from "./files-page-logic";
import { Icon } from "./icons";
import { Page } from "./page-kit";
import "./files-page.css";

const PAGE = 100;
/** How long a deleted tile takes to fade before it leaves the list (--t-2). */
const LEAVE_MS = 200;
const VIEW_KEY = "vixi:files-view";
const SORT_KEY = "vixi:files-sort";
const FILTER_KEY = "vixi:files-filter";

type Load = { k: "loading" } | { k: "ready" } | { k: "unsupported" } | { k: "error"; message: string };
type Layout = "grid" | "list";
/** A filter's paging state: the oldest item its pages reached and whether the instance has older matches. */
type ViewPage = { cursor: FileInfo | null; more: boolean };

const params = (f: ServerFilter) => ({ q: f.q, kinds: f.kinds, direction: f.direction, limit: PAGE });
/** Whether a file is one the filter's view covers (the same rule the instance applies). */
const inView = (f: ServerFilter) => (file: FileInfo) => (!f.direction || file.direction === f.direction)
  && (!f.kinds || f.kinds.includes(kindOfFile(file))) && filterFiles([file], { q: f.q }).length > 0;

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : fallback; } catch { return fallback; }
}
function store(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } }
const typing = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]");

export function FilesPage() {
  const t = useT("app.filesPage");
  const tc = useT("app.common");
  const tw = useT("app.workspace.files");
  const tu = useT("app.work.onboarding.connect.upload");
  const td = useT("app.chat.attachments");
  const ts = useT("app.work.spaces.add");
  const locale = useLocale();
  const router = useRouter();
  const { client, toast, onEvent } = useApp();

  const [load, setLoad] = useState<Load>({ k: "loading" });
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [views, setViews] = useState<Record<string, ViewPage>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [quick, setQuickState] = useState<QuickFilter>("all");
  const [sort, setSort] = useState<FileSort>("newest");
  const [layout, setLayout] = useState<Layout>("grid");
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<number | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(() => new Map());
  const searchRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const { dir, type } = quickFilter(quick);
  const filter = useMemo(() => serverFilter(dir, type, q), [dir, type, q]);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const view = views[filter.key];

  useEffect(() => { setLayout(stored(VIEW_KEY, ["grid", "list"] as const, "grid")); setSort(stored(SORT_KEY, FILE_SORTS, "newest")); setQuickState(stored(FILTER_KEY, QUICK_FILTERS, "all")); }, []);
  const setQuick = useCallback((k: QuickFilter) => { setQuickState(k); store(FILTER_KEY, k); }, []);
  const pickLayout = (l: Layout) => { setLayout(l); store(VIEW_KEY, l); };
  const pickSort = (s: FileSort) => { setSort(s); store(SORT_KEY, s); };

  /** First page of a view. "replace" (first load, Retry) starts over; "quiet" (focus, a turn ended) and "merge" keep
   * what is loaded, and the page is the truth for its own window (files deleted elsewhere drop out). */
  const loadFirst = useCallback(async (f: ServerFilter, mode: "replace" | "quiet" | "merge", signal?: AbortSignal) => {
    const page = await client.listFilesPage({ ...params(f), signal });
    if (signal?.aborted) return;
    const oldest = page.files[page.files.length - 1] ?? null;
    setFiles((have) => (mode === "replace" ? mergeFiles([], page.files) : applyFirstPage(have, page, inView(f))));
    setViews((v) => {
      const mine = v[f.key];
      // A quiet refresh keeps how far this view has paged; other views reload when picked again.
      const keep = mode !== "replace" && mine && mine.cursor && oldest && page.more ? mine : { cursor: oldest, more: page.more };
      return mode === "merge" ? { ...v, [f.key]: keep } : { [f.key]: keep };
    });
  }, [client]);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoad({ k: "loading" });
    try {
      await loadFirst(filterRef.current, quiet ? "quiet" : "replace");
      setLoad({ k: "ready" });
    } catch (e) {
      if (quiet) return;
      const s = statusOf(e);
      // Instances from before the files store.
      if (s === 404 || s === 405 || s === 501) setLoad({ k: "unsupported" });
      else setLoad({ k: "error", message: errorMessage(e) || t("loadError") });
    }
  }, [loadFirst, t]);
  useEffect(() => { void refresh(); }, [refresh]);

  // Chat titles for "in <chat>".
  useEffect(() => {
    let live = true;
    client.sessions(200).then((list) => {
      if (live) setTitles(new Map(list.filter((s) => s.title).map((s) => [s.id, String(s.title)])));
    }, () => undefined);
    return () => { live = false; };
  }, [client]);

  // Live: quietly refetch when the window comes back and shortly after any chat's run changes (a turn may make files).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => void refresh(true), 1500); };
    const onFocus = () => { if (document.visibilityState !== "hidden") soon(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const off = onEvent(SESSION_ACTIVITY, soon);
    return () => { if (timer) clearTimeout(timer); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); off(); };
  }, [onEvent, refresh]);

  // A filter the instance hasn't answered yet: loaded matches show at once; after 250 ms (typing) it asks for them all.
  const ready = load.k === "ready";
  useEffect(() => {
    if (!ready || view) { setSearching(false); return; }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      loadFirst(filter, "merge", ctrl.signal)
        .catch(() => undefined) // an older instance ignores q/kind/direction: the loaded matches still show
        .finally(() => { if (!ctrl.signal.aborted) setSearching(false); });
    }, 250);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [filter, view, ready, loadFirst]);

  const loadMore = useCallback(async () => {
    const f = filterRef.current;
    const last = views[f.key]?.cursor;
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await client.listFilesPage({ ...params(f), before: last.createdAt, beforeId: last.id });
      setFiles((have) => mergeFiles(have, page.files));
      setViews((v) => ({ ...v, [f.key]: { cursor: page.files[page.files.length - 1] ?? last, more: page.more && page.files.length > 0 } }));
    } catch (e) {
      toast(errorMessage(e) || t("loadError"), "error");
    } finally {
      setLoadingMore(false);
    }
  }, [client, views, loadingMore, t, toast]);
  const more = !!view?.more;

  // Paging sentinel.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) void loadMore(); }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, loadMore, load.k]);

  // What is on screen: filtered, sorted, in sections (by date for the date sorts, one titled section otherwise).
  const shown = useMemo(() => filterFiles(files, { dir, type, q }), [files, dir, type, q]);
  const sections = useMemo<Section<FileInfo>[]>(() => {
    if (!shown.length) return [];
    if (sort === "name" || sort === "size") return [{ key: sort, kind: "month", label: t(`sort.${sort}`), items: sortFiles(shown, sort, locale) }];
    const byDate = groupByDate(shown, { locale });
    return sort === "oldest" ? byDate.reverse().map((s) => ({ ...s, items: [...s.items].reverse() })) : byDate;
  }, [shown, sort, locale, t]);
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  // ---------------------------------------------------------------- selection
  const toggle = useCallback((id: string) => setSelected((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }), []);
  const clearSelection = useCallback(() => setSelected((s) => (s.size ? new Set() : s)), []);
  // Selection only ever covers what is on screen.
  useEffect(() => {
    setSelected((s) => {
      if (!s.size) return s;
      const ids = new Set(flat.map((f) => f.id));
      const n = new Set([...s].filter((id) => ids.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [flat]);
  const picked = useMemo(() => flat.filter((f) => selected.has(f.id)), [flat, selected]);

  // "/" focuses search, Esc clears the selection, ⌘/Ctrl+A selects everything shown (unless typing somewhere).
  const flatRef = useRef(flat);
  flatRef.current = flat;
  const undoRef = useRef<(list: FileInfo[]) => Promise<void>>(async () => undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && lastGone.current && !(e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true]")) {
        e.preventDefault();
        void undoRef.current(lastGone.current);
        return;
      }
      if (typing(e.target)) return;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === "Escape") clearSelection();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && flatRef.current.length) { e.preventDefault(); setSelected(new Set(flatRef.current.map((f) => f.id))); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearSelection]);

  // ---------------------------------------------------------------- delete + undo
  const restoring = useRef(new Set<string>());
  /** The delete Undo still covers: ⌘/Ctrl+Z brings it back, also from inside the preview (where Tab cannot reach the toast). */
  const lastGone = useRef<FileInfo[] | null>(null);
  const undo = useCallback(async (list: FileInfo[]) => {
    if (lastGone.current === list) lastGone.current = null;
    const todo = list.filter((f) => !restoring.current.has(f.id)); // a second press does nothing
    if (!todo.length) return;
    todo.forEach((f) => restoring.current.add(f.id));
    const back = await Promise.all(todo.map((file) => client.restoreFile(file.id).then((info) => ({ file, info, error: null as unknown }), (error: unknown) => ({ file, info: null, error }))));
    todo.forEach((f) => restoring.current.delete(f.id));
    const ok = back.filter((r) => r.info);
    const failed = back.find((r) => !r.info);
    ok.forEach((r) => forgetFile(r.file.id));
    if (ok.length) {
      setFiles((have) => ok.reduce((h, r) => undoReinsert(h, { ...r.file, ...r.info }), have));
      toast(ok.length === 1 ? t("restored", { name: ok[0]!.file.name }) : t("restoredMany", { count: ok.length }), "success");
    }
    if (failed) toast(statusOf(failed.error) === 404 ? t("restoreExpired") : errorMessage(failed.error) || t("restoreExpired"), "error");
  }, [client, t, toast]);

  undoRef.current = undo;
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  const remove = useCallback((all: FileInfo[], o?: { keepPreview?: boolean }) => {
    const list = all.filter((f) => !leavingRef.current.has(f.id)); // a second Delete while the tile fades does nothing
    if (!list.length) return;
    const ids = new Set(list.map((f) => f.id));
    // Deleted from the keyboard or a tile's own menu: the focus goes to the file that takes its place, so Delete can be
    // pressed again, instead of dropping to the top of the page.
    const at = (document.activeElement as HTMLElement | null)?.closest?.("[data-file-id]")?.getAttribute("data-file-id");
    const order = flatRef.current;
    const i = at && ids.has(at) ? order.findIndex((f) => f.id === at) : -1;
    const heir = i < 0 ? undefined : order.slice(i + 1).find((f) => !ids.has(f.id)) ?? order.slice(0, i).reverse().find((f) => !ids.has(f.id));
    const without = (s: Set<string>) => new Set([...s].filter((id) => !ids.has(id)));
    if (!o?.keepPreview) setPreview(null);
    setLeaving((s) => new Set([...s, ...ids]));
    setSelected(without);
    const results = list.map((file) => client.deleteFile(file.id).then((r) => ({ file, ok: true, undo: !!r?.restorableUntil, error: null as unknown }), (error: unknown) => ({ file, ok: false, undo: false, error })));
    setTimeout(() => {
      setFiles((have) => have.filter((f) => !ids.has(f.id)));
      setLeaving(without);
      if (heir) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(heir.id)}"] .fp-open`)?.focus());
    }, LEAVE_MS);
    void Promise.all(results).then((rs) => {
      const done = rs.filter((r) => r.ok);
      const failed = rs.filter((r) => !r.ok);
      done.forEach((r) => forgetFile(r.file.id)); // cards elsewhere in this session now show it as deleted
      if (failed.length) {
        setTimeout(() => setFiles((have) => failed.reduce((h, r) => undoReinsert(h, r.file), have)), LEAVE_MS);
        toast(`${t("deleteFailed")} ${errorMessage(failed[0]!.error)}`.trim(), "error");
      }
      if (!done.length) return;
      // Undo only where the instance keeps deleted files (it says until when); older instances delete for good.
      const text = done.length === 1 ? t("deleted", { name: done[0]!.file.name }) : t("deletedMany", { count: done.length });
      const gone = done.map((r) => r.file);
      const canUndo = done.every((r) => r.undo);
      lastGone.current = canUndo ? gone : null;
      toast(text, "success", canUndo ? { action: { label: t("undo"), onClick: () => void undo(gone) }, ms: 8000 } : undefined);
    });
  }, [client, t, toast, undo]);

  const download = useCallback(async (list: FileInfo[]) => {
    for (const f of list) {
      try { await downloadFile(client, f); } catch (e) { toast(errorMessage(e), "error"); break; }
    }
  }, [client, toast]);

  // What the preview walks: a file being deleted is out at once, so the position never counts it.
  const previewItems = useMemo(() => (leaving.size ? flat.filter((f) => !leaving.has(f.id)) : flat), [flat, leaving]);
  // Its last file deleted: the preview is over (and must not come back by itself when Undo or an upload refills the list).
  useEffect(() => { if (preview !== null && previewItems.length === 0) setPreview(null); }, [preview, previewItems.length]);
  // Closing the preview puts the list's focus on the file last looked at, not on the one the walk began with.
  const closePreview = useCallback((last?: { id?: string }) => {
    setPreview(null);
    requestAnimationFrame(() => {
      const tile = last?.id ? document.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(last.id)}"] .fp-open`) : null;
      if (tile) tile.focus();
      else if (!document.activeElement || document.activeElement === document.body) (document.querySelector<HTMLElement>(".fp-open") ?? searchRef.current)?.focus();
    });
  }, []);

  const openChat = useCallback((sessionId: string) => router.push(`/app?s=${encodeURIComponent(sessionId)}`), [router]);
  const showAll = () => { setQ(""); setQuick("all"); searchRef.current?.focus(); };

  // One batch, one answer: the button counts while it works, then a single line says what arrived and what did not
  // (with Retry for just those). Whatever arrived is brought into view if the filter or search would hide it.
  const uploadRef = useRef<(list: File[]) => Promise<void>>(async () => undefined);
  const upload = useCallback(async (list: File[]) => {
    setProgress((p) => ({ done: p?.done ?? 0, total: (p?.total ?? 0) + list.length }));
    const ok: FileInfo[] = [];
    const failed: File[] = [];
    let error = "";
    for (const f of list) {
      try { ok.push(await client.uploadFile({ data: f, name: f.name, mime: f.type || undefined, size: f.size })); }
      catch (e) { failed.push(f); error ||= errorMessage(e); }
      setProgress((p) => (p && p.done + 1 < p.total ? { ...p, done: p.done + 1 } : null));
    }
    if (ok.length === 1) toast(ts("uploadedOne", { name: ok[0]!.name ?? list[0]!.name }), "success");
    else if (ok.length) toast(t("upload.done", { count: ok.length }), "success");
    if (failed.length) {
      const text = failed.length === 1 ? td("didntUpload", { name: failed[0]!.name, error }).trim() : `${t("upload.failed", { count: failed.length })} ${error}`.trim();
      toast(text, "error", { ms: 12_000, action: { label: tc("retry"), onClick: () => void uploadRef.current(failed) } });
    }
    if (ok.some((info) => !inView(filterRef.current)(info))) { setQ(""); setQuick("all"); }
    void refresh(true);
  }, [client, toast, t, tc, ts, td, refresh, setQuick]);
  uploadRef.current = upload;
  const choose = () => pickRef.current?.click();

  const dateFmt = useMemo(() => {
    const year = new Date().getFullYear();
    const near = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    const far = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" });
    return (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : (d.getFullYear() === year ? near : far).format(d); };
  }, [locale]);

  // ---------------------------------------------------------------- render
  const supported = load.k !== "unsupported";
  const none = load.k === "ready" && files.length === 0;
  const bar = load.k === "loading" || (load.k === "ready" && !none);
  const selecting = selected.size > 0;

  let body: ReactNode;
  if (load.k === "loading") body = <Loading layout={layout} label={tc("loading")} />;
  else if (load.k === "unsupported") body = <div className="vx-fade"><Empty icon={<Icon name="folder" className="size-6" />} title={t("empty.title")}>{tw("empty.unsupported")}</Empty></div>;
  else if (load.k === "error") {
    body = (
      <div className="vx-fade" role="alert">
        <Empty icon={<Icon name="alert" className="size-6" />} title={t("loadError")} action={<button type="button" className="btn btn-secondary" onClick={() => void refresh()}><Icon name="retry" className="size-4" />{tc("retry")}</button>}>{load.message}</Empty>
      </div>
    );
  } else if (none) {
    body = (
      <div className="vx-fade" role="status">
        <Empty icon={<Icon name="folder" className="size-6" />} title={t("empty.title")} action={<button type="button" className="btn btn-secondary" onClick={choose} data-testid="files-upload-empty">{t("chooseFiles")}</button>}>{t("empty.body")}</Empty>
      </div>
    );
  } else if (shown.length === 0) {
    body = (
      <div className="vx-fade" role="status" key="none">
        <Empty icon={<Icon name="search" className="size-6" />} title={q.trim() ? t("noResults", { q: q.trim() }) : t("noMatches")} action={<button type="button" className="btn btn-secondary" onClick={showAll}>{t("clearFilters")}</button>} />
      </div>
    );
  } else {
    let i = 0;
    body = (
      <div className="fp-results" data-selecting={selecting || undefined}>
        {sections.map((s) => (
          <section key={s.key} className="fp-section" aria-labelledby={`fp-${s.key}`}>
            <h2 id={`fp-${s.key}`} className="section-title">{s.kind === "month" ? s.label : t(`sections.${s.kind}`)}</h2>
            <ul className={layout === "grid" ? "fp-grid vx-stagger" : "fp-list group vx-fade"} key={layout}>
              {s.items.map((f) => {
                const at = i++;
                return (
                  <Tile
                    key={f.id} file={f} layout={layout} leaving={leaving.has(f.id)} selected={selected.has(f.id)} selecting={selecting} date={dateFmt(f.createdAt)}
                    chatTitle={f.sessionId ? titles.get(f.sessionId) ?? t("untitledChat") : null}
                    onOpen={() => setPreview(at)} onToggle={() => toggle(f.id)} onDelete={() => remove([f])} onDownload={() => void download([f])}
                    onOpenChat={f.sessionId ? () => openChat(f.sessionId!) : undefined}
                  />
                );
              })}
            </ul>
          </section>
        ))}
        {more && (
          <div ref={sentinel} className="fp-more">
            <button type="button" className="btn btn-ghost" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore && <Spinner />}{t("loadMore")}</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <DropFrame enabled={supported} dragging={dragging} setDragging={setDragging} onFiles={upload} title={t("dropTitle")} body={t("dropBody")}>
      <Page wide>
        <PageHeader
          title={t("title")}
          description={t("lead")}
          actions={supported ? (
            <>
              <input ref={pickRef} type="file" multiple hidden onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ""; if (l.length) void upload(l); }} data-testid="files-upload-input" />
              <button type="button" className="btn btn-primary" onClick={choose} data-testid="files-upload">
                {progress ? <Spinner /> : <Icon name="upload" className="size-4" />}
                <span className="tabular-nums" aria-live="polite">{progress && progress.total > 1 ? t("upload.progress", { done: progress.done + 1, total: progress.total }) : tu("button")}</span>
              </button>
            </>
          ) : undefined}
        />
        {bar && (
          <Toolbar
            q={q} setQ={setQ} searchRef={searchRef} searching={searching} quick={quick} setQuick={setQuick}
            sort={sort} setSort={pickSort} layout={layout} setLayout={pickLayout}
          />
        )}
        <p className="sr-only" role="status">{load.k === "ready" && !none ? t("count", { count: shown.length }) : ""}</p>
        {body}
      </Page>
      <BulkBar
        count={picked.length} total={flat.length}
        onClear={clearSelection} onAll={() => setSelected(new Set(flat.map((f) => f.id)))}
        onDownload={() => void download(picked)} onDelete={() => remove(picked)}
      />
      {preview !== null && previewItems.length > 0 && <FilePreview items={previewItems} index={preview} openChat onClose={closePreview} onDelete={(it) => { const f = flat.find((x) => x.id === it.id); if (f) remove([f], { keepPreview: true }); }} />}
    </DropFrame>
  );
}

// ---------------------------------------------------------------- toolbar

function Toolbar({ q, setQ, searchRef, searching, quick, setQuick, sort, setSort, layout, setLayout }: {
  q: string; setQ: (v: string) => void; searchRef: React.RefObject<HTMLInputElement | null>; searching: boolean;
  quick: QuickFilter; setQuick: (v: QuickFilter) => void; sort: FileSort; setSort: (v: FileSort) => void; layout: Layout; setLayout: (v: Layout) => void;
}) {
  const t = useT("app.filesPage");
  const labels: Record<QuickFilter, string> = { all: t("all"), images: t("type.image"), documents: t("type.document"), vixi: t("madeByVixi"), uploaded: t("uploaded") };
  const icons: Record<QuickFilter, string> = { all: "apps", images: "image", documents: "file-text", vixi: "sparkle", uploaded: "upload" };
  const [sortOpen, setSortOpen] = useState(false);
  const sortWrap = useRef<HTMLDivElement>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);
  const closeSort = useCallback((o?: { refocus?: boolean }) => { setSortOpen(false); if (o?.refocus) sortBtn.current?.focus(); }, []);
  const onLayoutKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next: Layout = layout === "grid" ? "list" : "grid";
    setLayout(next);
    (e.currentTarget.querySelector(`[data-layout="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="fp-bar">
      <label className="search fp-search">
        <Icon name="search" className="size-4" />
        <span className="sr-only">{t("search")}</span>
        <input
          ref={searchRef} type="search" value={q} placeholder={t("search")} aria-keyshortcuts="/" enterKeyHint="search"
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } }}
          data-testid="files-search"
        />
        <span className="fp-search-end">
          {searching ? <Spinner className="size-3.5" />
            : q ? <button type="button" className="icon-btn icon-btn-sm" aria-label={t("clearSearch")} onClick={() => { setQ(""); searchRef.current?.focus(); }}><Icon name="x" className="size-4" /></button>
            : <kbd className="kbd" title={t("searchShortcut")}>/</kbd>}
        </span>
      </label>
      <div className="fp-filters chip-reveal-group" role="group" aria-label={t("which")}>
        {QUICK_FILTERS.map((k) => (
          <button key={k} type="button" className="chip chip-filter chip-reveal" aria-pressed={quick === k} data-open={quick === k} title={labels[k]} onClick={() => setQuick(k)} data-testid={`files-filter-${k}`}>
            <Icon name={icons[k]} className="size-4" /><span className="chip-label"><span>{labels[k]}</span></span>
          </button>
        ))}
      </div>
      <div className="fp-tools">
        <div ref={sortWrap} className="fp-anchor">
          <button
            ref={sortBtn} type="button" className="chip chip-reveal" aria-haspopup="menu" aria-expanded={sortOpen} aria-label={`${t("sort.label")}: ${t(`sort.${sort}`)}`} title={`${t("sort.label")}: ${t(`sort.${sort}`)}`}
            onClick={() => setSortOpen((v) => !v)} data-testid="files-sort"
          >
            <SortGlyph /><span className="chip-label"><span className="fp-sort-label">{t(`sort.${sort}`)}</span></span><Caret />
          </button>
          <MenuPopover open={sortOpen} onClose={closeSort} anchor={sortWrap} label={t("sort.label")} align="end" className="fp-pop">
            {FILE_SORTS.map((s) => <MenuItem key={s} radio checked={sort === s} onSelect={() => { setSort(s); closeSort({ refocus: true }); }} testid={`files-sort-${s}`}>{t(`sort.${s}`)}</MenuItem>)}
          </MenuPopover>
        </div>
        <div className="seg" role="radiogroup" aria-label={t("layout")} style={{ ["--n" as string]: 2, ["--i" as string]: layout === "grid" ? 0 : 1 }} onKeyDown={onLayoutKey}>
          <span className="seg-thumb" aria-hidden />
          <button type="button" role="radio" className="seg-opt" data-layout="grid" aria-checked={layout === "grid"} tabIndex={layout === "grid" ? 0 : -1} aria-label={t("grid")} title={t("grid")} onClick={() => setLayout("grid")} data-testid="files-view-grid"><GridGlyph /></button>
          <button type="button" role="radio" className="seg-opt" data-layout="list" aria-checked={layout === "list"} tabIndex={layout === "list" ? 0 : -1} aria-label={t("list")} title={t("list")} onClick={() => setLayout("list")} data-testid="files-view-list"><ListGlyph /></button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one file (card or row)

function Tile({ file, layout, leaving, selected, selecting, date, chatTitle, onOpen, onToggle, onDelete, onDownload, onOpenChat }: {
  file: FileInfo; layout: Layout; leaving: boolean; selected: boolean; selecting: boolean; date: string; chatTitle: string | null;
  onOpen: () => void; onToggle: () => void; onDelete: () => void; onDownload: () => void; onOpenChat?: () => void;
}) {
  const t = useT("app.filesPage");
  const kind = kindOfFile(file);
  const kindLabel = useKindLabel();
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeMenu = useCallback((o?: { refocus?: boolean }) => { setMenu(false); if (o?.refocus) moreBtn.current?.focus(); }, []);
  const run = (fn: () => void) => () => { setMenu(false); fn(); };
  const size = formatBytes(file.size);
  const sizeDate = [size, date].filter(Boolean).join(" · ");
  const about = [kindLabel(kind), file.direction === "out" ? t("fromVixi") : "", chatTitle ? t("inChat", { title: chatTitle }) : ""].filter(Boolean).join(" · ");
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); onDelete(); }
  };
  // Long-press (touch) opens the menu.
  const startPress = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch") return;
    press.current = setTimeout(() => { press.current = null; setMenu(true); }, 500);
  };
  const endPress = () => { if (press.current) { clearTimeout(press.current); press.current = null; } };
  const list = layout === "list";

  return (
    <li className={list ? "group-row fp-row" : "card fp-card"} data-file-id={file.id} data-selected={selected || undefined} data-leaving={leaving || undefined} data-menu={menu || undefined}>
      <button
        type="button" className="fp-open" onClick={() => { if (menu) return; if (selecting) onToggle(); else onOpen(); }} onKeyDown={onKey}
        onPointerDown={startPress} onPointerUp={endPress} onPointerLeave={endPress} onPointerCancel={endPress}
        onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}
        aria-label={t("openFile", { name: file.name })} title={file.name} data-testid="files-tile"
      >
        <FileThumb id={file.id} hasThumb={file.hasThumb} name={file.name} mime={file.mime} kind={kind} badge={!list} className="fp-thumb" />
        <span className="fp-text">
          <span className="fp-name">{file.name}</span>
          {list
            ? <span className="fp-meta"><span className="fp-narrow">{sizeDate}</span><span className="fp-wide">{about}</span></span>
            : <span className="fp-meta">{sizeDate}</span>}
        </span>
        {list && <><span className="fp-col">{size}</span><span className="fp-col">{date}</span></>}
      </button>
      <button type="button" role="checkbox" aria-checked={selected} className="fp-check" aria-label={t("select", { name: file.name })} onClick={onToggle} data-testid="files-select">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      </button>
      <div ref={wrap} className="fp-actions">
        <button ref={moreBtn} type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={menu} aria-label={t("menu", { name: file.name })} title={t("menu", { name: file.name })} onClick={() => setMenu((v) => !v)} data-testid="files-more">
          <Icon name="more" className="size-[18px]" />
        </button>
        <MenuPopover open={menu} onClose={closeMenu} anchor={wrap} label={t("menu", { name: file.name })} align="end" className="fp-pop">
          <MenuItem icon={<Icon name="eye" className="size-[18px]" />} onSelect={run(onOpen)}>{t("open")}</MenuItem>
          <MenuItem icon={<DownloadGlyph className="size-[18px]" />} onSelect={run(onDownload)}>{t("download")}</MenuItem>
          {onOpenChat && <MenuItem icon={<Icon name="chat" className="size-[18px]" />} onSelect={run(onOpenChat)}>{t("openChat")}</MenuItem>}
          <MenuItem icon={<Icon name="check-circle" className="size-[18px]" />} onSelect={run(onToggle)} testid="files-menu-select">{t(selected ? "deselect" : "selectOne")}</MenuItem>
          <div className="menu-sep" role="separator" />
          <button type="button" role="menuitem" tabIndex={-1} className="menu-item menu-item-danger" onClick={run(onDelete)}><Icon name="trash" className="size-[18px]" /><span className="min-w-0 flex-1">{t("delete")}</span></button>
        </MenuPopover>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- states and floating parts

/** Skeletons in the shape of what replaces them: a section title, then cards or rows. */
function Loading({ layout, label }: { layout: Layout; label: string }) {
  return (
    <div className="fp-results" aria-busy="true" aria-label={label}>
      <div className="fp-section">
        <div className="section-title"><Skeleton className="fp-skel-title" /></div>
        {layout === "grid" ? (
          <div className="fp-grid">
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className="card fp-card" aria-hidden>
                <Skeleton className="fp-thumb fp-skel-thumb" />
                <span className="fp-text"><Skeleton className="fp-skel-line" /><Skeleton className="fp-skel-line fp-skel-short" /></span>
              </div>
            ))}
          </div>
        ) : (
          <div className="fp-list group">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="group-row fp-row" aria-hidden>
                <span className="fp-open">
                  <Skeleton className="fp-thumb fp-skel-thumb" />
                  <span className="fp-text"><Skeleton className="fp-skel-line" /><Skeleton className="fp-skel-line fp-skel-short" /></span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Slides up from the bottom while files are selected. Stays mounted so it can slide away; hidden from keys and readers when closed. */
function BulkBar({ count, total, onClear, onAll, onDownload, onDelete }: {
  count: number; total: number; onClear: () => void; onAll: () => void; onDownload: () => void; onDelete: () => void;
}) {
  const t = useT("app.filesPage");
  const last = useRef(count);
  if (count > 0) last.current = count; // the number stays while the bar slides away
  return (
    <div className="fp-bulk" role="toolbar" aria-label={t("bulk")} data-state={count > 0 ? "open" : "closed"} data-testid="files-bulk">
      <button type="button" className="icon-btn" aria-label={t("clearSelection")} title={t("clearSelection")} onClick={onClear}><Icon name="x" className="size-[18px]" /></button>
      <span className="fp-bulk-count" aria-live="polite">{t("selected", { count: last.current })}</span>
      <button type="button" className={cx("btn btn-ghost", count >= total && "invisible")} onClick={onAll}>{t("selectAll")}</button>
      <button type="button" className="btn btn-secondary" onClick={onDownload} aria-label={t("download")} data-testid="files-bulk-download"><DownloadGlyph className="size-4" /><span className="fp-bulk-label">{t("download")}</span></button>
      <button type="button" className="btn btn-danger-outline" onClick={onDelete} aria-label={t("delete")} data-testid="files-bulk-delete"><Icon name="trash" className="size-4" /><span className="fp-bulk-label">{t("delete")}</span></button>
    </div>
  );
}

/** The page plus a page-wide drop target: the overlay fades in over everything while files are dragged in. */
function DropFrame({ children, enabled, dragging, setDragging, onFiles, title, body }: {
  children: ReactNode; enabled: boolean; dragging: boolean; setDragging: (v: boolean) => void; onFiles: (files: File[]) => void; title: string; body: string;
}) {
  const has = (e: React.DragEvent) => enabled && [...e.dataTransfer.types].includes("Files");
  return (
    <div
      className="fp-frame"
      onDragEnter={(e) => { if (has(e)) { e.preventDefault(); setDragging(true); } }}
      onDragOver={(e) => { if (has(e)) e.preventDefault(); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => { if (!has(e)) return; e.preventDefault(); setDragging(false); const l = [...e.dataTransfer.files]; if (l.length) onFiles(l); }}
    >
      {children}
      <div className="fp-dropzone" data-state={dragging ? "open" : "closed"} aria-hidden data-testid="files-drop">
        <div className="fp-dropzone-box">
          <span className="tile tile-lg"><Icon name="upload" className="size-[22px]" /></span>
          <p className="fp-dropzone-title">{title}</p>
          <p className="fp-dropzone-body">{body}</p>
        </div>
      </div>
    </div>
  );
}

const GridGlyph = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </svg>
);
const ListGlyph = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M4 6.5h16M4 12h16M4 17.5h16" /></svg>
);
const SortGlyph = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M7 5v14M7 19l-3-3M7 19l3-3M17 19V5M17 5l-3 3M17 5l3 3" /></svg>
);
