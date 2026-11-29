"use client";
// The chat list inside the app sidebar (side.tsx): search, workspaces, chats grouped Today / Yesterday / Previous 7 days /
// Older, inline rename, one "more" menu per row. The chat page owns it while it is open; other pages show it read-only.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isRunActive, snippetParts, type Session, type SessionSearchHit } from "@hermes/client";
import { MESSAGE_SEARCH_MIN, isPinned, loadSidebarSessions, userSessions, filterSessions, groupSessions, messageHits } from "../../../lib/chat-ui";
import { PREFETCH_HOVER_MS } from "../../../lib/chat-prefetch";
import { sessionTitle } from "../../../lib/format";
import { useT } from "../../i18n/provider";
import { ErrorBox, Skeleton } from "../../ui";
import { MAX_TITLE } from "../../../lib/chat-core";
import { ToolGlyph, UiGlyph } from "./tool-icons";
import { Icon } from "../icons";
import { LearnGlyph } from "../../learn/ui/glyphs";
import { OriginBadge } from "./origin-badge";
import { useBackClose } from "../../../lib/back-stack";
import { errorMessage } from "../../../lib/hermes";
import { useRouter } from "../../../platform/router";
import { useSidebar } from "../side";
import { ContextMenu, useContextMenuTrigger, type ContextMenuItem, type ContextMenuPoint } from "../modals";
import { useApp } from "../app-root";
import { rowClickIntent, useChatWindows } from "../../../lib/chat-windows";
import { DEFAULT_LIST_PREFS, deviceCounts, deviceOptions, groupByDevice, listPrefsKey, mergeFiltered, parseListPrefs, pickableComputers, sessionDeviceRefs, type ChatListPrefs, type DeviceOption } from "../../../lib/devices-ui";
import { useDevices } from "../use-devices";
import { OnlineDot, OsGlyph } from "../live/os-glyph";
import "../live/live.css";
import { groupByWorkspace } from "../../../lib/workspaces-ui";
import { useWorkspaces } from "../workspaces/use-workspaces";
import { WorkspacesSection, chatDragProps } from "../workspaces/sidebar-workspaces";
import { MoveToWorkspaceMenu } from "../workspaces/move-to-workspace";
import { WorkspaceMark } from "../workspaces/workspace-mark";
import "./team/asks.css";

export { useDesktop } from "../side";

export interface SidebarProps {
  sessions: Session[] | null;
  error: string | null;
  active: string | null;
  /** Ids animating out after a delete. */
  leaving: ReadonlySet<string>;
  onSelect: (id: string) => void;
  /** The pointer rests on (or presses) a chat's row: its open is likely, start reading it (chat page; lib/chat-prefetch). */
  onPrefetch?: (id: string) => void;
  /** Omit on pages that only list chats (no New chat of their own, no rename, no delete). */
  onNew?: () => void;
  onRename?: (id: string, title: string) => void;
  onDelete?: (s: Session) => void;
  /** Pin a chat to the top of the list or unpin it. Omit to hide the menu entry. */
  onPin?: (s: Session, pinned: boolean) => void;
  /** Archive a chat out of the list, or restore an archived one. Omit to hide the entry and the Archived section. */
  onArchive?: (s: Session, archived: boolean) => void;
  /** The archived chats (loaded when the Archived section opens, and again after each archive / restore). */
  loadArchived?: () => Promise<Session[]>;
  /** Export a chat (opens the print/PDF view). Omit to hide the menu entry. */
  onExport?: (s: Session) => void;
  onRetry: () => void;
  /** Bumped to start renaming this id (header title click). */
  renameRequest?: { id: string; n: number } | null;
  /** Set when older chats exist beyond what is loaded (the list is the newest N): loads more. */
  onMore?: () => void;
  /** Full-text search over every message (the instance's index). Omit, or fail, and the box filters titles only. */
  searchMessages?: (q: string) => Promise<SessionSearchHit[]>;
  /**
   * The chats of one device (its id, or "cloud") straight from the server: a device filter must see every chat, not
   * only the page that is loaded. Omit and the filter works on the loaded rows alone.
   */
  loadForDevice?: (device: string) => Promise<Session[]>;
  /**
   * Chats with an open helper ask (approval or question) waiting for the person, by session id (the ROOT chat). The row
   * shows a "needs you" mark in place of its running dot. Feed it from `GET swarm/asks` on (re)connect plus the account
   * events `swarm.ask` (add `sessionId`) / `swarm.ask.done` (remove it once that chat has no other open ask), and the open
   * chat's own store. A row whose `run_state` is `waiting_for_approval` shows the mark too, without this.
   */
  needsYou?: NeedsYou;
}
/** Session ids, or chat.tsx's `asksBySession` (session id → its open ask ids; an empty set counts as none). */
export type NeedsYou = ReadonlySet<string> | ReadonlyMap<string, ReadonlySet<string>>;
const needsYouHas = (n: NeedsYou | undefined, id: string): boolean => !!n && (n instanceof Map ? (n.get(id)?.size ?? 0) > 0 : n.has(id));

const SEARCH_DEBOUNCE_MS = 300;

/** The instance's message hits for the query, debounced; only the latest query's answer lands. Empty while offline. */
function useMessageSearch(q: string, search: SidebarProps["searchMessages"]): { hits: SessionSearchHit[]; pending: boolean } {
  const [state, setState] = useState<{ q: string; hits: SessionSearchHit[] }>({ q: "", hits: [] });
  const query = q.trim();
  const on = !!search && query.length >= MESSAGE_SEARCH_MIN;
  useEffect(() => {
    if (!on) return;
    let live = true;
    const timer = setTimeout(() => {
      search!(query).then((hits) => { if (live) setState({ q: query, hits }); }, () => { if (live) setState({ q: query, hits: [] }); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [on, query, search]);
  if (!on) return { hits: [], pending: false };
  return { hits: state.q === query ? state.hits : [], pending: state.q !== query };
}

const GROUP_KEYS = { "Today": "today", "Yesterday": "yesterday", "Previous 7 days": "previous7", "Older": "older" } as const;
const NONE: ReadonlySet<string> = new Set();

/** The chat page's list, shown inside the app sidebar (its search and list slots). While mounted it owns them. */
export function ChatsSidebar(p: SidebarProps) {
  const side = useSidebar();
  const onNew = useRef(p.onNew);
  onNew.current = p.onNew;
  const { claim } = side;
  useLayoutEffect(() => claim(() => onNew.current?.()), [claim]);
  return <ChatsPanel {...p} />;
}

/** The same list on every other page: read from the account's index, opens a chat on click. */
export function SidebarChats({ needsYou }: { needsYou?: NeedsYou } = {}) {
  const { client, instance } = useApp();
  const router = useRouter();
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = instance?.status === "running";
  // `running` flips once /v1/me answers, so two loads can overlap: only the newest one may set the list.
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    loadSidebarSessions(client, running).then(
      (l) => { if (n !== seq.current) return; setSessions(l); setError(null); },
      (e) => { if (n !== seq.current) return; setSessions((s) => s ?? []); setError(errorMessage(e)); },
    );
  }, [client, running]);
  useEffect(() => { load(); }, [load]);
  return <ChatsPanel sessions={sessions} error={error} active={null} leaving={NONE} onSelect={(id) => router.push(`/app?s=${encodeURIComponent(id)}`)} onRetry={load} needsYou={needsYou} />;
}

function ChatsPanel(p: SidebarProps) {
  const t = useT("app.chat.sidebar");
  const tsw = useT("app.chat.swarm");
  const tc = useT("app.common");
  const side = useSidebar();
  const desktop = side.desktop;
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [menu, setMenu] = useState<{ s: Session; at: ContextMenuPoint } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  // Hover prefetch: only once the pointer rests on a row (sweeping down the list reads nothing); a press reads at once.
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rest = (id: string | null) => {
    if (hover.current) clearTimeout(hover.current);
    hover.current = id && p.onPrefetch ? setTimeout(() => p.onPrefetch?.(id), PREFETCH_HOVER_MS) : null;
  };
  useEffect(() => () => { if (hover.current) clearTimeout(hover.current); }, []);
  // Device filter + group-by (devices-live §E4), per viewer (localStorage; memory only when storage is blocked).
  const { user } = useApp();
  const td = useT("app.chat.devices");
  const [prefs, setPrefsState] = useState<ChatListPrefs>(DEFAULT_LIST_PREFS);
  useEffect(() => { try { setPrefsState(parseListPrefs(localStorage.getItem(listPrefsKey(user.id)))); } catch { /* storage blocked */ } }, [user.id]);
  const setPrefs = (patch: Partial<ChatListPrefs>) => setPrefsState((cur) => {
    const next = { ...cur, ...patch };
    try { localStorage.setItem(listPrefsKey(user.id), JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });
  // Workspaces (contract §D1): assignments this client made or heard about win over the loaded rows until the list refreshes.
  const tw = useT("app.workspaces");
  const twin = useT("app.windows");
  const win = useChatWindows();
  const { state: wsState } = useWorkspaces();
  const [moveMenu, setMoveMenu] = useState<{ s: Session; at: ContextMenuPoint } | null>(null);
  const sessions = useMemo(() => {
    const a = wsState.assigned;
    if (!p.sessions) return p.sessions;
    const mine = userSessions(p.sessions); // internal subagent chats are never a row, a search hit or a count (QA-022)
    if (!Object.keys(a).length) return mine;
    return mine.map((s) => (s.id in a && s.workspace?.id !== a[s.id]?.id ? { ...s, workspace: a[s.id] ?? null } : s));
  }, [p.sessions, wsState.assigned]);
  const hasWorkspaces = !!wsState.list?.some((w) => !w.archived) || !!sessions?.some((s) => s.workspace);
  const counts = useMemo(() => deviceCounts(sessions ?? []), [sessions]);
  // The filter menu lists every paired computer (the device store), not only the ones the loaded rows happen to mention;
  // counts are shown only when the loaded rows are the whole list (no "Show older chats").
  const dev = useDevices();
  const options = useMemo(() => deviceOptions(dev.computers ? pickableComputers(dev.computers) : null, counts.devices, !p.onMore), [dev.computers, counts.devices, p.onMore]);
  const hasDevices = options.length > 0;
  // A filter left from a removed device shows all, but only once the computers are known (not while they still load).
  const filter = prefs.filter === "all" || prefs.filter === "cloud" || options.some((d) => d.id === prefs.filter) || (dev.computers === null && !!prefs.filter) ? prefs.filter : "all";
  const byDevice = hasDevices && prefs.group === "device";
  const byWorkspace = hasWorkspaces && prefs.group === "workspace";
  // With a device filter the server is asked for that device's chats (`device=`): the loaded page is only the newest N.
  const { loadForDevice } = p;
  const loadedCount = sessions?.length ?? 0;
  const [remote, setRemote] = useState<{ filter: string; rows: Session[] } | null>(null);
  useEffect(() => {
    if (filter === "all" || !loadForDevice) { setRemote(null); return; }
    let live = true;
    loadForDevice(filter).then((rows) => { if (live) setRemote({ filter, rows: userSessions(rows) }); }, () => { /* the loaded rows stand in */ });
    return () => { live = false; };
  }, [filter, loadForDevice, loadedCount]);
  const groups = useMemo(() => {
    const all = filterSessions(mergeFiltered(remote?.filter === filter ? remote.rows : null, sessions ?? [], hasDevices || filter === "cloud" ? filter : "all"), q);
    const pins = all.filter(isPinned);
    const list = pins.length ? all.filter((s) => !isPinned(s)) : all;
    type G = { label: string; title: string; os: string | null; ws?: { emoji: string | null; color: string | null } | null; items: Session[] };
    const top: G[] = pins.length ? [{ label: "pinned", title: t("pinnedGroup"), os: null, items: groupSessions(pins).flatMap((g) => g.items) }] : [];
    const rest = ((): G[] => {
    if (byWorkspace) return groupByWorkspace(list, wsState.list, tw("noWorkspace")).map((g): G => ({ label: `ws:${g.key}`, title: g.label, os: null, ws: g.none ? null : { emoji: g.emoji, color: g.color }, items: g.items }));
    return byDevice
      ? groupByDevice(list, td("cloud")).map((g): G => ({ label: g.key, title: g.label, os: g.cloud ? "cloud" : g.os, items: g.items }))
      : groupSessions(list).map((g): G => ({ label: g.label as string, title: t(`groups.${GROUP_KEYS[g.label]}`), os: null, items: g.items }));
    })();
    return [...top, ...rest];
  }, [sessions, remote, q, filter, byDevice, byWorkspace, hasDevices, td, t, tw, wsState.list]);
  const filterName = filter === "all" ? null : filter === "cloud" ? td("cloud") : options.find((d) => d.id === filter)?.name ?? null;
  const found = useMessageSearch(q, p.searchMessages);
  const byId = useMemo(() => new Map((sessions ?? []).map((s) => [s.id, s])), [sessions]);
  const inMessages = useMemo(
    () => messageHits(found.hits, new Set(groups.flatMap((g) => g.items.map((s) => s.id)))),
    [found.hits, groups],
  );

  // A rename asked from the chat header: the sidebar comes forward with that row's title field open.
  useEffect(() => {
    if (!p.renameRequest) return;
    const s = p.sessions?.find((x) => x.id === p.renameRequest!.id);
    if (s) { side.setOpen(true); setRenaming(s.id); setText(sessionTitle(s)); }
  }, [p.renameRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (id: string) => {
    const next = text.trim();
    setRenaming(null);
    const s = p.sessions?.find((x) => x.id === id);
    if (next && s && next !== sessionTitle(s)) p.onRename?.(id, next);
  };

  // A chat that has a window of its own is focused there (never opened twice); ⌘/Ctrl/Option-click opens one.
  const choose = (id: string, e?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }) => {
    if (win.supported && ((e && rowClickIntent(e, true) === "window") || win.elsewhere(id))) { win.openIn(id); if (id === p.active) p.onNew?.(); return; }
    p.onSelect(id);
  };
  const menuItems: ContextMenuItem[] = menu ? [
    ...(win.supported ? [{ id: "new-window", testid: "menu-new-window", label: twin("openInNew"), icon: <UiGlyph name="window" className="size-4" />, onSelect: () => { win.openIn(menu.s.id); if (menu.s.id === p.active) p.onNew?.(); } }] : []),
    ...(p.onRename ? [{ id: "rename", label: t("rename"), icon: <UiGlyph name="edit" className="size-4" />, onSelect: () => { setRenaming(menu.s.id); setText(sessionTitle(menu.s)); } }] : []),
    ...(p.onPin ? [{ id: "pin", label: isPinned(menu.s) ? t("unpin") : t("pin"), icon: <LearnGlyph name="pin" className="size-4" />, onSelect: () => p.onPin!(menu.s, !isPinned(menu.s)) }] : []),
    { id: "move-ws", label: tw("moveToEllipsis"), icon: <Icon name="folder" className="size-4" />, onSelect: () => setMoveMenu(menu) },
    ...(p.onExport ? [{ id: "export", label: t("export"), icon: <LearnGlyph name="printer" className="size-4" />, onSelect: () => p.onExport!(menu.s) }] : []),
    ...(p.onArchive ? [{ id: "archive", label: t("archive"), icon: <LearnGlyph name="archive" className="size-4" />, onSelect: () => p.onArchive!(menu.s, true) }] : []),
    ...(p.onDelete ? [{ id: "delete", label: t("delete"), icon: <UiGlyph name="trash" className="size-4" />, danger: true, onSelect: () => p.onDelete!(menu.s) }] : []),
  ] : [];

  // Bumped when the archived set changes (a chat archived or restored here), so an open Archived section reloads.
  const archivedVersion = useMemo(() => ({}), [p.sessions?.length]);
  const groupOpts: Array<{ key: ChatListPrefs["group"]; on: boolean; label: string }> = [
    { key: "date", on: !byDevice && !byWorkspace, label: td("sidebar.date") },
    ...(hasDevices ? [{ key: "device" as const, on: byDevice, label: td("sidebar.device") }] : []),
    ...(hasWorkspaces ? [{ key: "workspace" as const, on: byWorkspace, label: tw("groupBy") }] : []),
  ];
  const groupIndex = Math.max(0, groupOpts.findIndex((o) => o.on));

  const searchField = (
    <label className="search">
      <span className="sr-only">{t("searchLabel")}</span>
      <UiGlyph name="search" />
      <input
        type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchPlaceholder")} data-testid="chat-search"
        onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } }}
      />
    </label>
  );

  const list = (
    <>
      {!q.trim() && <WorkspacesSection desktop={desktop} onNavigate={() => { if (!desktop) side.setOpen(false); }} />}
      {(hasDevices || hasWorkspaces) && !q.trim() && !!sessions?.length && (
        <div className="side-view" data-testid="session-view-row">
          {hasDevices ? <DeviceFilterMenu counts={counts} options={options} complete={!p.onMore} value={filter} onChange={(f) => setPrefs({ filter: f })} label={filterName ?? td("sidebar.all")} /> : <span className="side-label !m-0 !p-0">{t("chats")}</span>}
          <div className="seg side-seg" role="group" aria-label={td("sidebar.groupBy")} style={{ ["--n" as string]: groupOpts.length, ["--i" as string]: groupIndex }}>
            <span aria-hidden className="seg-thumb" />
            {groupOpts.map((o) => (
              <button key={o.key} type="button" className="seg-opt" title={o.label} aria-pressed={o.on} onClick={() => setPrefs({ group: o.key })} data-testid={`group-${o.key}`}>{o.label}</button>
            ))}
          </div>
        </div>
      )}
      {p.sessions === null && (
        <div aria-hidden className="vx-fade pt-3">
          <Skeleton className="mx-2.5 mb-2 h-3 w-12" />
          {["w-3/4", "w-1/2", "w-5/6", "w-2/3", "w-2/5"].map((w) => <div key={w} className="side-row"><Skeleton className={`h-3.5 ${w}`} /></div>)}
        </div>
      )}
      {p.error && <div className="p-1 pt-3"><ErrorBox onRetry={p.onRetry}>{p.error}</ErrorBox></div>}
      {p.sessions?.length === 0 && !p.error && <p className="side-note">{t("none")}</p>}
      {!!p.sessions?.length && !groups.length && !inMessages.length && !found.pending && (q.trim()
        ? <p className="side-note">{t("noMatch", { query: q.trim() })}</p>
        : filterName && (
          <div className="side-note">
            <p>{td("sidebar.noneOn", { name: filterName })}</p>
            <button type="button" className="link mt-1" onClick={() => setPrefs({ filter: "all" })}>{td("sidebar.showAll")}</button>
          </div>
        ))}
      {groups.map((g) => (
        <section key={g.label} aria-label={g.title} data-testid="session-group">
          <h3 className="side-label">{g.os && <OsGlyph os={g.os} className="size-3" />}{g.ws && <WorkspaceMark emoji={g.ws.emoji} color={g.ws.color} size="sm" />}<span className="truncate">{g.title}</span></h3>
          <ul>
            {g.items.map((s) => {
              const title = sessionTitle(s);
              const current = s.id === p.active;
              // A helper's ask (any depth) or the chat's own card waits for the person.
              const needs = needsYouHas(p.needsYou, s.id) || s.run_state === "waiting_for_approval";
              return (
                <ChatRow key={s.id} leaving={p.leaving.has(s.id)} onMenu={(at) => setMenu({ s, at })}>
                  {renaming === s.id ? (
                    <form onSubmit={(e) => { e.preventDefault(); commit(s.id); }}>
                      <input
                        autoFocus aria-label={t("titleLabel")} value={text} maxLength={MAX_TITLE} onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setText(e.target.value)} onBlur={() => commit(s.id)}
                        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRenaming(null); } }}
                        className="input input-sm side-rename"
                      />
                    </form>
                  ) : (
                    <>
                      <button
                        type="button" onClick={(e) => choose(s.id, e)} aria-current={current ? "true" : undefined} {...chatDragProps(s.id, desktop)}
                        onPointerEnter={(e) => { if (e.pointerType === "mouse") rest(s.id); }} onPointerLeave={() => rest(null)}
                        onPointerDown={() => { rest(null); p.onPrefetch?.(s.id); }}
                        onKeyDown={(e) => { if (win.supported && e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); choose(s.id, { metaKey: true }); } }}
                        onDoubleClick={() => { if (p.onRename) { setRenaming(s.id); setText(title); } }}
                        className="side-row side-chat"
                      >
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                        {win.supported && win.open.has(s.id) && <span className="row-window" role="img" aria-label={twin("openInWindow")} title={twin("openInWindow")} data-testid="row-window"><UiGlyph name="window" className="size-3.5" /></span>}
                        {needs && <span className="ask-needs vx-pop" role="img" aria-label={tsw("team.needsYou")} title={tsw("team.needsYou")} data-testid="row-needs" />}
                        {isPinned(s) && g.label !== "pinned" && <LearnGlyph name="pin" className="size-3 shrink-0 text-faint-text" />}
                        {!byWorkspace && s.workspace && <span className="inline-flex" title={tw("inWorkspace", { name: s.workspace.name })} aria-label={tw("inWorkspace", { name: s.workspace.name })} role="img" data-testid="row-workspace"><WorkspaceMark emoji={null} color={s.workspace.color} dot /></span>}
                        <RowDevices session={s} hide={byDevice ? g.label : null} needs={needs} multi={options.length > 1} />
                      </button>
                      <button
                        type="button" className="icon-btn icon-btn-sm side-more" aria-label={`${tc("more")}: ${title}`} title={tc("more")} aria-haspopup="menu" aria-expanded={menu?.s.id === s.id}
                        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ s, at: { x: r.left, y: r.bottom + 4 } }); }}
                      >
                        <UiGlyph name="more" />
                      </button>
                    </>
                  )}
                </ChatRow>
              );
            })}
          </ul>
        </section>
      ))}
      {inMessages.length > 0 && (
        <section aria-label={t("inMessages")} data-testid="message-hits">
          <h3 className="side-label">{t("inMessages")}</h3>
          <ul>
            {inMessages.map((h) => {
              const known = byId.get(h.sessionId);
              const title = known ? sessionTitle(known) : h.title ?? t("untitled");
              return (
                <li key={h.sessionId}>
                  <button type="button" onClick={(e) => choose(h.sessionId, e)} aria-current={h.sessionId === p.active ? "true" : undefined} className="side-row side-hit">
                    <span className="w-full truncate">{title}</span>
                    {h.snippet && (
                      <span className="line-clamp-2 w-full text-fs-13 leading-[18px] text-muted">
                        {snippetParts(h.snippet).map((part, i) => (part.hit ? <mark key={i} className="bg-transparent font-semibold text-text">{part.text}</mark> : <span key={i}>{part.text}</span>))}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {p.onArchive && p.loadArchived && !q.trim() && <ArchivedSection load={p.loadArchived} version={archivedVersion} active={p.active} onSelect={p.onSelect} onRestore={(s) => p.onArchive!(s, false)} />}
      {p.onMore && <div className="pt-2"><button type="button" className="btn btn-ghost btn-sm btn-block" data-testid="more-chats" onClick={p.onMore}>{t("older")}</button></div>}
    </>
  );

  return (
    <>
      <ContextMenu at={menu?.at ?? null} items={menuItems} label={t("actions")} onClose={closeMenu} />
      <MoveToWorkspaceMenu at={moveMenu?.at ?? null} sessionId={moveMenu?.s.id ?? null} current={moveMenu?.s.workspace ?? null} onClose={() => setMoveMenu(null)} />
      {side.searchSlot && createPortal(searchField, side.searchSlot)}
      {side.listSlot && createPortal(list, side.listSlot)}
    </>
  );
}

/** The devices a chat used (small OS marks, names in the tooltip), with the running dot; cloud chats keep the origin badge.
 *  `hide`: the device the row is grouped under (already in its heading). */
/** `multi`: more than one computer is paired. With one, the computer is the same on every row, so it is not drawn on any (one place per thing). */
function RowDevices({ session, hide, needs = false, multi = true }: { session: Session; hide: string | null; needs?: boolean; multi?: boolean }) {
  const td = useT("app.chat.devices");
  const refs = sessionDeviceRefs(session);
  // "Needs you" takes the running dot's place (one mark per row).
  if (!refs.length) return <OriginBadge session={needs ? { ...session, run_state: undefined } : session} compact />;
  const shown = multi ? refs.filter((r) => r.id !== hide) : [];
  const running = !needs && isRunActive(session.run_state);
  const label = td("usedOn", { names: refs.map((r) => r.name).join(", ") });
  if (!multi && !running) return null;
  return (
    <span className="lv-row-devs" title={label} aria-label={label} role="img" data-testid="row-devices">
      {running && <span aria-hidden className="dot me-0.5 text-accent" style={{ animation: "vx-breathe 1.4s ease-in-out infinite" }} />}
      {shown.slice(0, 2).map((r) => <OsGlyph key={r.id} os={r.os} className="size-3.5" />)}
      {shown.length > 2 && <span className="text-fs-11">+{shown.length - 2}</span>}
    </span>
  );
}

/** "All chats ▾": filter the list by device (with counts). */
function DeviceFilterMenu({ counts, options, complete, value, onChange, label }: {
  counts: ReturnType<typeof deviceCounts>;
  /** Every paired computer (device store), plus devices only the rows know. */
  options: DeviceOption[];
  /** The loaded rows are the whole list: only then are the numbers true. */
  complete: boolean;
  value: string; onChange: (f: string) => void; label: string;
}) {
  const td = useT("app.chat.devices");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useBackClose(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); root.current?.querySelector<HTMLElement>("button")?.focus(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
    return () => { document.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  const pick = (f: string) => { onChange(f); setOpen(false); };
  const opt = (f: string, icon: ReactNode, name: string, n: number | null, extra?: ReactNode) => (
    <button key={f} type="button" role="menuitemradio" aria-checked={value === f} className="menu-item" onClick={() => pick(f)} data-testid={`filter-${f}`}>
      <span className="menu-icon">{icon}</span>
      <span className="min-w-0 truncate">{name}</span>{extra}
      {n !== null && <span className="menu-kbd">{n}</span>}
    </button>
  );
  return (
    <div ref={root} className="relative min-w-0">
      <button type="button" className="chip" aria-haspopup="menu" aria-expanded={open} aria-label={td("sidebar.filter")} title={td("sidebar.filter")}
        data-on={value !== "all" || undefined} onClick={() => setOpen((o) => !o)} data-testid="device-filter">
        <span className="min-w-0 truncate">{label}</span>
        <UiGlyph name="chevron-down" className="chip-caret" strokeWidth={2.4} />
      </button>
      <div role="menu" aria-label={td("sidebar.filter")} className="menu pop side-filter-menu" data-state={open ? "open" : "closed"} inert={!open || undefined}>
        {opt("all", <ToolGlyph name="chat" className="size-4" />, td("sidebar.all"), complete ? counts.all : null)}
        {opt("cloud", <OsGlyph os="cloud" className="size-4" />, td("cloud"), complete ? counts.cloud : null)}
        <div className="menu-sep" />
        {options.map((d) => opt(d.id, <OsGlyph os={d.os} className="size-4" />, d.name, d.count, <OnlineDot online={d.online} className="ms-0.5 !size-1.5" />))}
      </div>
    </div>
  );
}

/** A chat row; right-click, Menu key or long-press opens its context menu. */
function ChatRow({ leaving, onMenu, children }: { leaving: boolean; onMenu: (at: ContextMenuPoint) => void; children: ReactNode }) {
  const trig = useContextMenuTrigger(onMenu);
  return <li className="side-leave" data-leaving={leaving} {...trig}><div className="side-item">{children}</div></li>;
}

/** "Archived ▸": collapsed by default; opening it loads the archived chats. Click opens one, Restore brings it back. */
function ArchivedSection({ load, version, active, onSelect, onRestore }: { load: () => Promise<Session[]>; version: object; active: string | null; onSelect: (id: string) => void; onRestore: (s: Session) => void }) {
  const t = useT("app.chat.sidebar");
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Session[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(false);
    load().then((r) => { if (live) setRows(r); }, () => { if (live) { setRows([]); setFailed(true); } });
    return () => { live = false; };
  }, [open, load, version]);
  return (
    <section aria-label={t("archivedGroup")} data-testid="archived-section">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="side-label side-label-btn" data-testid="archived-toggle">
        <span className="truncate">{t("archivedGroup")}</span>
        <UiGlyph name="chevron-down" className="side-chev" strokeWidth={2} />
      </button>
      <div className="vx-collapse" data-open={open}>
        <div inert={!open || undefined}>
          {open && (rows === null
            ? <div className="side-row" aria-hidden><Skeleton className="h-3.5 w-3/5" /></div>
            : rows.length === 0
              ? <p className="side-note">{failed ? t("archivedFailed") : t("archivedNone")}</p>
              : (
                <ul>
                  {rows.map((s) => (
                    <li key={s.id} className="side-item">
                      <button type="button" onClick={() => onSelect(s.id)} aria-current={s.id === active ? "true" : undefined} className="side-row side-chat">
                        <span className="min-w-0 flex-1 truncate">{sessionTitle(s)}</span>
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm side-more" onClick={() => { setRows((r) => r?.filter((x) => x.id !== s.id) ?? null); onRestore(s); }} data-testid="archived-restore">{t("restore")}</button>
                    </li>
                  ))}
                </ul>
              ))}
        </div>
      </div>
    </section>
  );
}
