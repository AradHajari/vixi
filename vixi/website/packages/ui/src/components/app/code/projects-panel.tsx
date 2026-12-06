"use client";
// The Projects panel (Orca's sidebar density in Vixi's design system): a header with notifications, filter, add folder and
// new; one folder row per project with its chats / worktrees under it, each with a status dot, agent marks, the plug for
// the connected computer, a compact age and a one-line subtitle. Add a project: folder picker or browser, GitHub clone, new project, drag a folder in, ⌘O.
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useT } from "../../i18n/provider";
import { Icon } from "../icons";
import { Skeleton, Spinner } from "../../ui";
import { AGENT_LABEL, AGENT_MARK, ageLabel, filterProjects, projectState, sortChats } from "./logic";
import { AddProjectDialog, type AddApi } from "./add-project";
import type { AgentId, ChatRow, Project } from "./types";
import { Pop } from "./pop";
import "./code.css";

export function AgentMark({ agent, title }: { agent: AgentId; title?: boolean }) {
  return <span className="ag" data-agent={agent} title={title === false ? undefined : AGENT_LABEL[agent]} aria-label={AGENT_LABEL[agent]} role="img">{AGENT_MARK[agent]}</span>;
}

export interface ProjectsPanelProps {
  projects: Project[] | null;           // null = loading
  error?: string | null;
  onRetry?: () => void;
  rows: Record<string, ChatRow[]>;
  activeSessionId?: string | null;
  /** The project the open chat (or the chat about to start) belongs to: its row is highlighted. */
  activeProjectId?: string | null;
  /** Chats waiting for the person (the bell's count). */
  attention?: number;
  onOpenChat: (row: ChatRow) => void;
  onOpenProject: (p: Project) => void;
  onNewChat: (p: Project | null) => void;
  /** The Add a project flow (native picker or in-app browser, GitHub clone, new project). */
  add: AddApi;
  onNotifications?: () => void;
  /** Max chats listed under a project before "N more". */
  maxRows?: number;
  collapsedInit?: string[];
  /** No block when there are no projects yet (the sidebar): just the header with its add button. */
  quietEmpty?: boolean;
  /** Open the Add a project dialog (⌘O pressed outside Code: side.tsx sends /app/code?add=1). */
  openAdd?: boolean;
}

export function ProjectsPanel(p: ProjectsPanelProps) {
  const t = useT("app.code.projects");
  const [q, setQ] = useState("");
  const [filtering, setFiltering] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(p.collapsedInit ?? []));
  const [showAll, setShowAll] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropPath, setDropPath] = useState<string | null>(null);
  const max = p.maxRows ?? 5;
  const list = useMemo(() => (p.projects ? filterProjects(p.projects, p.rows, q) : null), [p.projects, p.rows, q]);
  const filterRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (filtering) filterRef.current?.focus(); }, [filtering]);
  useEffect(() => {   // ⌘O / Ctrl+O: add a project (never while typing in a field)
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === "TEXTAREA" || el.isContentEditable)) return;
        e.preventDefault(); setDropPath(null); setAdding(true);
      }
    };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  }, []);
  useEffect(() => { if (p.openAdd) { setDropPath(null); setAdding(true); } }, [p.openAdd]);
  const toggle = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const onDrag = (e: DragEvent) => { if (Array.from(e.dataTransfer.types).some((x) => x === "Files" || x === "text/uri-list" || x === "text/plain")) { e.preventDefault(); setDragging(true); } };
  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setDragging(false);
    const f = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    const text = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
    // A browser hides where a dropped folder lives: then the dialog says so and offers the folder browser instead.
    const v = f?.path || text.trim() || (e.dataTransfer.files?.length || e.dataTransfer.items?.length ? "\u0000dropped" : "");
    if (v) { setDropPath(v); setAdding(true); }
  };

  return (
    <section className="pp" aria-label={t("title")} onDragEnter={onDrag} onDragOver={onDrag} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }} onDrop={onDrop} style={{ position: "relative" }}>
      <div className="pp-head">
        <h2 className="pp-title">{t("title")}</h2>
        {!!p.attention && <button className="icon-btn icon-btn-sm" aria-label={t("notifications")} title={t("notifications")} onClick={p.onNotifications}><Icon name="bell" className="size-4" /><span className="pp-badge" aria-label={t("waitingCount", { count: p.attention })}>{p.attention}</span></button>}
        {(p.projects?.length ?? 0) >= 8 && <button className="icon-btn icon-btn-sm" aria-label={t("filter")} title={t("filter")} aria-pressed={filtering} onClick={() => { setFiltering((v) => { if (v) setQ(""); return !v; }); }}><Icon name="sliders" className="size-4" /></button>}
        <button className="icon-btn icon-btn-sm" aria-label={t("addFolder")} title={t("addFolder")} data-testid="projects-add" onClick={() => { setDropPath(null); setAdding(true); }}><Icon name="plus" className="size-4" /></button>
      </div>
      {filtering && (
        <div className="pp-filter vx-fade"><input ref={filterRef} className="input input-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("filterPlaceholder")} aria-label={t("filter")} onKeyDown={(e) => { if (e.key === "Escape") { setQ(""); setFiltering(false); } }} /></div>
      )}
      {list === null ? (
        <div className="pp-skel" role="status" aria-busy="true" aria-label={t("loading")}>{[70, 90, 60, 80, 55].map((w, i) => <Skeleton key={i} className="h-4" />)}</div>
      ) : p.error ? (
        <div className="pp-empty" role="alert"><Icon name="alert" className="size-6" /><p>{p.error}</p>{p.onRetry && <button className="btn btn-secondary btn-sm" onClick={p.onRetry}>{t("retry")}</button>}</div>
      ) : !p.projects?.length ? (
        p.quietEmpty ? null : <div className="pp-empty"><p>{t("emptyTitle")}</p><button className="btn btn-primary btn-sm" data-testid="projects-add-empty" onClick={() => setAdding(true)}>{t("addFolder")}</button></div>
      ) : !list.length ? (
        <div className="pp-empty"><p>{t("noMatch", { q })}</p></div>
      ) : (
        <div className="pp-list vx-stagger" role="tree" aria-label={t("title")}>
          {list.map((proj) => {
            const rows = sortChats(p.rows[proj.id] ?? []);
            const open = !collapsed.has(proj.id) || !!q;
            const shown = showAll.has(proj.id) ? rows : rows.slice(0, max);
            return (
              <div key={proj.id} role="treeitem" aria-expanded={open} tabIndex={0} aria-selected={proj.id === p.activeProjectId} data-testid="project-item"
                aria-label={t("itemAria", { name: proj.name, state: proj.status === "cloning" ? t("cloning") : proj.status === "error" ? t("state.error") : t(`state.${rows.length ? projectState(rows) : "sleeping"}`) })}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;   // keys on the buttons inside keep their own meaning
                  if (e.key === "Enter") { e.preventDefault(); p.onOpenProject(proj); }
                  else if (e.key === "ArrowRight" && !open) { e.preventDefault(); toggle(proj.id); }
                  else if (e.key === "ArrowLeft" && open) { e.preventDefault(); toggle(proj.id); }
                }}>
                <div className="pp-proj" role="group" style={{ cursor: "default" }} data-active={proj.id === p.activeProjectId ? "" : undefined} aria-current={proj.id === p.activeProjectId ? "true" : undefined}>
                  <button className="pp-proj" style={{ padding: 0, height: "auto", flex: 1, minWidth: 0 }} aria-expanded={open} onClick={() => toggle(proj.id)} onDoubleClick={() => p.onOpenProject(proj)}>
                    <Icon name="chevron-down" className="size-3.5 pp-chev" />
                    <Icon name="folder" className="size-4" />
                    <span className="pp-name" title={proj.repos.map((r) => r.path).join("\n")}>{proj.name}</span>
                  </button>
                  {proj.status === "cloning" && <span className="pp-clone"><Spinner className="size-3.5" label={t("cloning")} /> {t("cloning")}</span>}
                  {proj.status === "ready" && <span className="pp-dot" data-state={rows.length ? projectState(rows) : "sleeping"} aria-hidden style={{ marginInlineEnd: 4 }} />}
                  <span className="pp-proj-act">
                    <button className="icon-btn icon-btn-sm" aria-label={t("openProject", { name: proj.name })} onClick={() => p.onOpenProject(proj)}><Icon name="external" className="size-3.5" /></button>
                    <button className="icon-btn icon-btn-sm" aria-label={t("newChatIn", { name: proj.name })} onClick={() => p.onNewChat(proj)}><Icon name="plus" className="size-3.5" /></button>
                  </span>
                </div>
                {proj.status === "error" && <p className="pp-err">{proj.statusDetail ?? t("projectError")}</p>}
                {open && (
                  <div role="group" className="vx-fade">
                    {shown.map((r) => (
                      <button key={r.chat.sessionId} role="treeitem" className="pp-row" data-state={r.state} aria-current={r.chat.sessionId === p.activeSessionId} onClick={() => p.onOpenChat(r)}>
                        <span className="pp-dot" data-state={r.state} role="img" aria-label={t(`state.${r.state}`)} />
                        <span className="pp-t">{r.chat.title ?? t("untitled")}</span>
                        <span className="pp-meta">
                          {r.chat.mode === "worktree" && r.chat.worktreeBranch && <Icon name="code" className="size-3" aria-label={r.chat.worktreeBranch} />}
                          <span className="pp-plug" data-on={r.computerOnline} role="img" aria-label={t(r.computerOnline ? "online" : "offline")}><Icon name="plug" /></span>
                          <span>{ageLabel(r.chat.lastActive)}</span>
                        </span>
                        {r.subtitle && (
                          <span className="pp-sub">{r.subtitle}</span>
                        )}
                      </button>
                    ))}
                    {rows.length > max && !showAll.has(proj.id) && <button className="pp-more link" onClick={() => setShowAll((s) => new Set(s).add(proj.id))}>{t("moreChats", { count: rows.length - max })}</button>}
                    {!rows.length && proj.status === "ready" && <button className="pp-more link" onClick={() => p.onNewChat(proj)}>{t("startChat")}</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {dragging && <div className="pp-drop vx-fade" aria-hidden>{t("dropHere")}</div>}
      <AddProjectDialog open={adding} initial={dropPath ?? ""} onClose={() => setAdding(false)} api={p.add} />
    </section>
  );
}
