"use client";
// The sidebar's "Workspaces" section (workspaces contract §D1): pinned first, emoji/colour, name, chat count and open-todo
// count; "+" on a row starts a new chat in it; "+ New workspace"; collapsible (remembered per viewer). On desktop a chat row
// dragged onto a workspace moves it there (rows set CHAT_DRAG_TYPE, see chatDragProps).
import { useEffect, useState, type DragEvent } from "react";
import { errorMessage } from "../../../lib/hermes";
import { newChatInWorkspaceHref, sectionPrefsKey, workspaceHref } from "../../../lib/workspaces-ui";
import { usePathname, useRouter } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { useWorkspaces } from "./use-workspaces";
import { WorkspaceDialog } from "./workspace-dialog";
import { WorkspaceMark } from "./workspace-mark";
import "./ws.css";

export const CHAT_DRAG_TYPE = "application/x-vixi-chat";
/** Spread on a chat row (desktop) so it can be dropped on a workspace. */
export function chatDragProps(sessionId: string, enabled: boolean) {
  if (!enabled) return {};
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(CHAT_DRAG_TYPE, sessionId); e.dataTransfer.effectAllowed = "move"; },
  };
}

const MAX_SHOWN = 8;

export function WorkspacesSection({ onNavigate, desktop }: { onNavigate?: () => void; desktop: boolean }) {
  const t = useT("app.workspaces");
  const { user, toast } = useApp();
  const { store, state } = useWorkspaces();
  const router = useRouter();
  const path = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [all, setAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [drop, setDrop] = useState<string | null>(null);
  useEffect(() => { try { setCollapsed(localStorage.getItem(sectionPrefsKey(user.id)) === "1"); } catch { /* storage blocked */ } }, [user.id]);
  const toggle = () => setCollapsed((c) => { try { localStorage.setItem(sectionPrefsKey(user.id), c ? "0" : "1"); } catch { /* blocked */ } return !c; });

  const list = (state.list ?? []).filter((w) => !w.archived);
  const shown = all ? list : list.slice(0, MAX_SHOWN);
  const go = (href: string) => { onNavigate?.(); router.push(href); };
  const onDrop = (id: string) => (e: DragEvent) => {
    const sid = e.dataTransfer.getData(CHAT_DRAG_TYPE);
    setDrop(null);
    if (!sid) return;
    e.preventDefault();
    const w = list.find((x) => x.id === id);
    store.moveSession(sid, id).then(() => toast(t("moved", { name: w?.name ?? "" }), "success", { key: "ws-move" }), (x) => toast(errorMessage(x), "error"));
  };

  return (
    <section className="wks-sec" aria-label={t("title")} data-testid="ws-section">
      <div className="wks-sec-head">
        {/* No workspaces yet: the heading and its "+" are the whole section (nothing to fold). */}
        <button type="button" className="side-label wks-sec-toggle" aria-expanded={list.length ? !collapsed : undefined} onClick={list.length ? toggle : () => setCreating(true)} data-testid="ws-section-toggle">
          <span className="truncate">{t("title")}</span>
          {list.length > 0 && <Icon name="chevron-down" className="size-3" strokeWidth={2} />}
        </button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={t("newWorkspace")} title={t("newWorkspace")} onClick={() => setCreating(true)} data-testid="ws-new-icon">
          <Icon name="plus" className="size-4" />
        </button>
      </div>
      {list.length > 0 && (
        <div className="vx-collapse" data-open={!collapsed} inert={collapsed || undefined}>
          <ul>
            {shown.map((w) => {
              const href = workspaceHref(w.id);
              const current = path === href || path === decodeURIComponent(href);
              return (
                <li key={w.id} className="wks-li">
                  <button
                    type="button" className="side-row" aria-current={current ? "page" : undefined} data-drop={drop === w.id || undefined} data-testid="ws-row"
                    onClick={() => go(href)}
                    {...(desktop ? {
                      onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (drop !== w.id) setDrop(w.id); } },
                      onDragLeave: () => setDrop((d) => (d === w.id ? null : d)),
                      onDrop: onDrop(w.id),
                    } : {})}
                  >
                    <WorkspaceMark emoji={w.emoji} color={w.color} size="sm" />
                    <span className="wks-row-name">{w.name}</span>
                    <span className="wks-row-meta" aria-label={t("rowMeta", { chats: w.sessionCount, todos: w.openTodos })} title={t("rowMeta", { chats: w.sessionCount, todos: w.openTodos })}>{w.sessionCount}</span>
                  </button>
                  <button type="button" className="icon-btn icon-btn-sm wks-row-add" aria-label={t("newChatIn", { name: w.name })} title={t("newChatIn", { name: w.name })} onClick={() => go(newChatInWorkspaceHref(w.id))} data-testid="ws-row-new-chat">
                    <Icon name="plus" className="size-4" />
                  </button>
                </li>
              );
            })}
            {list.length > MAX_SHOWN && (
              <li><button type="button" className="side-row wks-more" onClick={() => setAll((a) => !a)}>{all ? t("showLess") : t("showAll", { count: list.length })}</button></li>
            )}
          </ul>
        </div>
      )}
      <WorkspaceDialog open={creating} onClose={() => setCreating(false)} onDone={(w) => go(workspaceHref(w.id))} />
    </section>
  );
}
