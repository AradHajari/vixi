"use client";
// /app/w/<id>: one workspace (workspaces contract §D2). Header (emoji, name, kind, status, ⋯ menu), Continue (a new chat in
// this workspace), Brief (summary, Done so far, Key facts; inline edit; History with restore), Next up (the workspace's
// todo list) and Chats (newest first, each with its log summary). Kept live by the workspace events (use-workspaces.ts).
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { HermesApiError, type Session, type WorkspaceBrief, type WorkspaceBriefVersion, type WorkspaceDetail } from "@hermes/client";
import { askConfirm } from "../../../lib/confirm";
import { relativeTime, sessionTitle } from "../../../lib/format";
import { errorMessage } from "../../../lib/hermes";
import { sessionTime } from "../../../lib/chat-ui";
import {
  BRIEF_LIMITS, GOAL_MAX, briefEmpty, clampBrief, itemsToLines, linesToItems, newChatInWorkspaceHref, splitTodos,
} from "../../../lib/workspaces-ui";
import Link, { useParams, useRouter } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { ErrorBox, Modal, Skeleton, SkeletonRow, SkeletonText, Spinner } from "../../ui";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { ContextMenu, type ContextMenuItem, type ContextMenuPoint } from "../modals";
import { useScopeNotifyItem } from "../notify-scope";
import { BackLink, Card, EmptyState, Page } from "../page-kit";
import { useWorkspace, useWorkspaces } from "./use-workspaces";
import { WorkspaceDialog } from "./workspace-dialog";
import { WorkspaceMark } from "./workspace-mark";
import "./ws.css";

export function WorkspacePage() {
  const t = useT("app.workspaces");
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id ?? "");
  const { detail, error, reload } = useWorkspace(id || null);
  const notFound = !!error && /not.?found|404/i.test(error);

  return (
    <Page wide>
      <div className="page-head-back"><BackLink href="/app">{t("page.back")}</BackLink></div>
      {!detail && error && (notFound
        ? <EmptyState icon="folder" title={t("page.notFound")} action={<Link href="/app" className="btn btn-secondary">{t("page.back")}</Link>} testid="ws-not-found" />
        : <ErrorBox onRetry={() => void reload()}>{error}</ErrorBox>)}
      {!detail && !error && <PageSkeleton />}
      {detail && <WorkspaceView w={detail} />}
    </Page>
  );
}

function PageSkeleton() {
  return (
    <div aria-busy="true" className="vx-fade">
      <div className="wks-hero"><Skeleton className="size-11 rounded-[12px]" /><div className="wks-hero-text grid gap-3 pt-1"><Skeleton className="h-7 w-64 max-w-full" /><Skeleton className="h-3.5 w-40" /></div></div>
      <div className="wks-grid">
        <div className="wks-col">
          <div className="card p-4"><Skeleton className="mb-5 h-4 w-24" /><SkeletonText lines={4} /></div>
          <div className="group"><SkeletonRow /><SkeletonRow /><SkeletonRow /></div>
        </div>
        <div className="card p-4"><Skeleton className="mb-5 h-4 w-24" /><SkeletonText lines={3} /></div>
      </div>
    </div>
  );
}

function WorkspaceView({ w }: { w: WorkspaceDetail }) {
  const t = useT("app.workspaces");
  const router = useRouter();
  const { client, toast } = useApp();
  const { store } = useWorkspaces();
  const [menu, setMenu] = useState<ContextMenuPoint | null>(null);
  const [editing, setEditing] = useState(false);
  const cont = () => router.push(newChatInWorkspaceHref(w.id));

  // The chats in this workspace (control's index), merged with the log summaries; refreshed when the count changes.
  const [chats, setChats] = useState<Session[] | null>(null);
  useEffect(() => {
    let live = true;
    client.controlSessions(200, undefined, w.id).then((l) => { if (live) setChats(l); }, () => { if (live) setChats((c) => c ?? []); });
    return () => { live = false; };
  }, [client, w.id, w.sessionCount, w.lastActiveAt]);

  const patch = useCallback(async (p: Parameters<typeof store.update>[1], ok?: string) => {
    try { await store.update(w.id, p); if (ok) toast(ok, "success", { key: "ws-patch" }); } catch (e) { toast(errorMessage(e), "error"); }
  }, [store, w.id, toast]);

  // Notifications for every chat in this workspace (a chat's or project's own setting still wins: docs/NOTIFICATIONS.md).
  const notifyItem = useScopeNotifyItem("workspace");
  const items: ContextMenuItem[] = [
    { id: "edit", label: t("page.edit"), icon: <Icon name="edit" className="size-4" />, onSelect: () => setEditing(true) },
    { id: "pin", label: w.pinned ? t("page.unpin") : t("page.pin"), icon: <Icon name="up" className="size-4" />, onSelect: () => void patch({ pinned: !w.pinned }) },
    notifyItem(w.id),
    ...(w.status !== "paused" ? [{ id: "pause", label: t("page.pause"), icon: <Icon name="clock" className="size-4" />, onSelect: () => void patch({ status: "paused" }) }] : []),
    ...(w.status !== "active" ? [{ id: "resume", label: t("page.resume"), icon: <Icon name="refresh" className="size-4" />, onSelect: () => void patch({ status: "active" }) }] : []),
    ...(w.status !== "done" ? [{ id: "done", label: t("page.markDone"), icon: <Icon name="check-circle" className="size-4" />, onSelect: () => void patch({ status: "done" }) }] : []),
    { id: "archive", separator: true, label: w.archived ? t("page.unarchive") : t("page.archive"), icon: <Icon name="archive" className="size-4" />, onSelect: () => void patch({ archived: !w.archived }, w.archived ? undefined : t("page.archived")) },
    {
      id: "delete", label: t("page.delete"), icon: <Icon name="trash" className="size-4" />, danger: true, onSelect: async () => {
        const yes = await askConfirm({ title: t("page.deleteTitle", { name: w.name }), body: t("page.deleteBody"), confirmLabel: t("page.delete"), danger: true });
        if (!yes) return;
        try { await store.remove(w.id); toast(t("page.deleted", { name: w.name }), "success"); router.replace("/app"); } catch (e) { toast(errorMessage(e), "error"); }
      },
    },
  ];

  const fresh = w.sessionCount === 0 && briefEmpty(w.brief) && !w.log.length;
  return (
    <div data-testid="ws-page" className="vx-fade">
      <header className="wks-hero">
        <WorkspaceMark emoji={w.emoji ?? "📁"} color={w.color} size="lg" />
        <div className="wks-hero-text">
          <h1 className="page-title" data-testid="ws-title">{w.name}</h1>
          <div className="wks-meta">
            <span className={STATUS_BADGE[w.status] ?? "badge"} data-status={w.status}>{t(`status.${w.status}`)}</span>
            <span>{t(`kind.${w.kind}`)}</span>
            <span aria-hidden>·</span>
            <span>{t("chatCount", { count: w.sessionCount })}</span>
            {w.lastActiveAt > 0 && <><span aria-hidden>·</span><span>{t("page.active", { when: relativeTime(w.lastActiveAt) })}</span></>}
            {w.pinned && <><span aria-hidden>·</span><span>{t("page.pinned")}</span></>}
            {w.archived && <><span aria-hidden>·</span><span>{t("page.archivedTag")}</span></>}
          </div>
          {w.goal && <p className="page-lead">{w.goal}</p>}
        </div>
        <div className="wks-hero-acts">
          <button type="button" className="btn btn-primary" onClick={cont} data-testid="ws-continue"><Icon name="chat" className="size-4" />{t("page.continue")}</button>
          <button type="button" className="icon-btn icon-btn-lg" aria-label={t("page.more")} title={t("page.more")} aria-haspopup="menu" aria-expanded={!!menu}
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu(menu ? null : { x: r.right - 220, y: r.bottom + 6 }); }} data-testid="ws-menu">
            <Icon name="more" className="size-[18px]" />
          </button>
        </div>
      </header>
      <ContextMenu at={menu} items={items} label={t("page.more")} onClose={() => setMenu(null)} />
      <WorkspaceDialog open={editing} onClose={() => setEditing(false)} edit={w} />

      {fresh ? <FreshWorkspace w={w} onContinue={cont} onGoal={(goal) => patch({ goal })} /> : (
        <div className="wks-grid">
          <div className="wks-col">
            <BriefCard w={w} />
            <ChatsCard w={w} chats={chats} />
          </div>
          <NextUpCard w={w} />
        </div>
      )}
    </div>
  );
}

const STATUS_BADGE: Record<string, string> = { active: "badge badge-accent", paused: "badge badge-warn", done: "badge badge-success" };

/* ---------------- empty state for a brand-new workspace ---------------- */

function FreshWorkspace({ w, onContinue, onGoal }: { w: WorkspaceDetail; onContinue: () => void; onGoal: (g: string) => Promise<void> }) {
  const t = useT("app.workspaces.page");
  const [goal, setGoal] = useState(w.goal);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => { e.preventDefault(); setBusy(true); await onGoal(goal.trim()); setBusy(false); };
  return (
    <Card className="wks-fresh vx-rise" data-testid="ws-fresh">
      <WorkspaceMark emoji={w.emoji ?? "📁"} color={w.color} size="lg" />
      <h2>{t("freshTitle")}</h2>
      <p>{t("freshBody")}</p>
      <form onSubmit={save} className="mt-5 flex w-full max-w-md flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="ws-goal">{t("goalLabel")}</label>
        <input id="ws-goal" className="input flex-1" maxLength={GOAL_MAX} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t("goalPlaceholder")} />
        <button type="submit" className="btn btn-secondary" disabled={busy || goal.trim() === w.goal}>{busy && <Spinner />}{t("saveGoal")}</button>
      </form>
      <button type="button" className="btn btn-primary mt-4" onClick={onContinue}><Icon name="chat" className="size-4" />{t("startFirst")}</button>
    </Card>
  );
}

/* ---------------- brief ---------------- */

function BriefCard({ w }: { w: WorkspaceDetail }) {
  const t = useT("app.workspaces.brief");
  const { toast } = useApp();
  const { store } = useWorkspaces();
  const [edit, setEdit] = useState<{ summary: string; done: string; facts: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  const b = w.brief;

  const start = () => setEdit({ summary: b.summary, done: itemsToLines(b.done), facts: itemsToLines(b.facts) });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const next: WorkspaceBrief = clampBrief({ summary: edit.summary, done: linesToItems(edit.done, BRIEF_LIMITS.doneItems), facts: linesToItems(edit.facts, BRIEF_LIMITS.factItems) });
    setBusy(true);
    try { await store.setBrief(w.id, next, w.briefVersion); setEdit(null); }
    catch (x) {
      if (x instanceof HermesApiError && x.code === "version_conflict") { toast(t("conflict"), "error", { ms: 8000 }); void store.loadDetail(w.id); }
      else toast(errorMessage(x), "error");
    } finally { setBusy(false); }
  };

  return (
    <Card data-testid="ws-brief">
      <div className="wks-card-head">
        <h2>{t("title")}</h2>
        {!edit && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHistory(true)} data-testid="ws-brief-history">{t("history")}</button>}
        {!edit && <button type="button" className="btn btn-ghost btn-sm" onClick={start} data-testid="ws-brief-edit"><Icon name="edit" className="size-3.5" />{t("edit")}</button>}
      </div>
      <div className="wks-card-body">
        {edit ? (
          <form onSubmit={save} className="vx-fade grid gap-4">
            <div>
              <label className="label" htmlFor="ws-b-sum">{t("summary")}</label>
              <textarea id="ws-b-sum" className="textarea wks-ta" maxLength={BRIEF_LIMITS.summary} value={edit.summary} onChange={(e) => setEdit({ ...edit, summary: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="ws-b-done">{t("done")}</label>
              <textarea id="ws-b-done" className="textarea wks-ta" value={edit.done} onChange={(e) => setEdit({ ...edit, done: e.target.value })} placeholder={t("onePerLine")} />
            </div>
            <div>
              <label className="label" htmlFor="ws-b-facts">{t("facts")}</label>
              <textarea id="ws-b-facts" className="textarea wks-ta" value={edit.facts} onChange={(e) => setEdit({ ...edit, facts: e.target.value })} placeholder={t("onePerLine")} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setEdit(null)} disabled={busy}>{t("cancel")}</button>
              <button type="submit" className="btn btn-primary" disabled={busy} data-testid="ws-brief-save">{busy && <Spinner />}{t("save")}</button>
            </div>
          </form>
        ) : briefEmpty(b) ? (
          <p className="wks-muted">{t("empty")}</p>
        ) : (
          <>
            {b.summary ? <p className="wks-summary">{b.summary}</p> : <p className="wks-muted">{t("noSummary")}</p>}
            {b.done.length > 0 && <><h3 className="wks-sub">{t("done")}</h3><ul className="wks-list" data-done>{[...b.done].reverse().map((x, i) => <li key={i}>{x}</li>)}</ul></>}
            {b.facts.length > 0 && <><h3 className="wks-sub">{t("facts")}</h3><ul className="wks-list">{b.facts.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
          </>
        )}
      </div>
      <BriefHistory open={history} onClose={() => setHistory(false)} w={w} />
    </Card>
  );
}

function BriefHistory({ open, onClose, w }: { open: boolean; onClose: () => void; w: WorkspaceDetail }) {
  const t = useT("app.workspaces.brief");
  const { client, toast } = useApp();
  const { store } = useWorkspaces();
  const [versions, setVersions] = useState<WorkspaceBriefVersion[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    setVersions(null); setErr(null);
    client.workspaceBriefVersions(w.id).then(setVersions, (e) => setErr(errorMessage(e)));
  }, [open, client, w.id, w.briefVersion]);
  const restore = async (v: number) => {
    setBusy(v);
    try { await store.revertBrief(w.id, v); toast(t("restored", { version: v }), "success"); onClose(); } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(null); }
  };
  return (
    <Modal open={open} onClose={onClose} title={t("historyTitle")} description={t("historyBody")} size="lg">
      {err && <ErrorBox>{err}</ErrorBox>}
      {!versions && !err && <div className="group" aria-busy="true"><SkeletonRow /><SkeletonRow /><SkeletonRow /></div>}
      {versions?.length === 0 && <p className="wks-muted">{t("noHistory")}</p>}
      {!!versions?.length && (
        <ol className="group vx-fade" data-testid="ws-brief-versions">
          {versions.map((v) => (
            <li key={v.version} className="group-row !items-start">
              <div className="min-w-0 flex-1">
                <p className="group-title">{t("version", { version: v.version })} <span className="ms-1 text-fs-13 font-normal text-faint-text">{v.actor === "agent" ? t("byVixi") : t("byYou")} · {relativeTime(v.createdAt)}</span></p>
                <p className="group-detail mt-0.5 line-clamp-3">{v.brief.summary || t("noSummary")}</p>
                {(v.brief.done.length > 0 || v.brief.facts.length > 0) && <p className="mt-0.5 text-fs-12 text-faint-text">{t("counts", { done: v.brief.done.length, facts: v.brief.facts.length })}</p>}
              </div>
              {v.version === w.briefVersion
                ? <span className="badge">{t("current")}</span>
                : <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void restore(v.version)}>{busy === v.version && <Spinner className="size-3" />}{t("restore")}</button>}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

/* ---------------- next up ---------------- */

function NextUpCard({ w }: { w: WorkspaceDetail }) {
  const t = useT("app.workspaces.next");
  const { toast } = useApp();
  const { store } = useWorkspaces();
  const { open, done } = useMemo(() => splitTodos(w.todos), [w.todos]);
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const toggle = (id: string, d: boolean) => void store.setTodoDone(w.id, id, d).catch((e) => toast(errorMessage(e), "error"));
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    setAdding(true);
    try { await store.addTodo(w.id, v); setText(""); } catch (x) { toast(errorMessage(x), "error"); } finally { setAdding(false); }
  };
  return (
    <Card data-testid="ws-next">
      <div className="wks-card-head"><h2>{t("title")}</h2>{open.length > 0 && <span className="wks-card-count">{open.length}</span>}</div>
      <div className="wks-card-body">
        {open.length === 0 && <p className="wks-muted pb-2">{t("empty")}</p>}
        <ul>
          {open.map((x) => (
            <li key={x.id} className="wks-todo" data-testid="ws-todo">
              <button type="button" role="checkbox" aria-checked={false} className="wks-check" aria-label={t("complete", { title: x.title })} onClick={() => toggle(x.id, true)}><Icon name="check" className="size-3" strokeWidth={3} /></button>
              <span className="min-w-0 flex-1">{x.title}</span>
              {x.assignee === "vixi" && <span className="badge wks-who">{t("vixi")}</span>}
            </li>
          ))}
        </ul>
        {w.todoListId && (
          <form onSubmit={add} className="mt-2 flex gap-2">
            <label className="sr-only" htmlFor="ws-add-todo">{t("add")}</label>
            <input id="ws-add-todo" className="input input-sm flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("addPlaceholder")} maxLength={200} data-testid="ws-add-todo" />
            <button type="submit" className="btn btn-secondary" disabled={adding || !text.trim()}>{adding ? <Spinner /> : <Icon name="plus" className="size-4" />}<span className="max-sm:sr-only">{t("add")}</span></button>
          </form>
        )}
        {done.length > 0 && (
          <div className="mt-3">
            <button type="button" className="btn btn-ghost btn-sm -ms-2" aria-expanded={showDone} onClick={() => setShowDone((s) => !s)}>
              <Icon name="chevron-right" className="wks-chev size-3.5 rtl:-scale-x-100" />{t("done", { count: done.length })}
            </button>
            <div className="vx-collapse" data-open={showDone} inert={!showDone || undefined}>
              <ul>
                {done.map((x) => (
                  <li key={x.id} className="wks-todo" data-done>
                    <button type="button" role="checkbox" aria-checked className="wks-check" aria-label={t("reopen", { title: x.title })} onClick={() => toggle(x.id, false)}><Icon name="check" className="size-3" strokeWidth={3} /></button>
                    <span className="min-w-0 flex-1">{x.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

/* ---------------- chats ---------------- */

function ChatsCard({ w, chats }: { w: WorkspaceDetail; chats: Session[] | null }) {
  const t = useT("app.workspaces.chats");
  const rows = useMemo(() => {
    const log = new Map(w.log.map((l) => [l.sessionId, l]));
    const out: Array<{ id: string; title: string; summary: string | null; at: number }> = [];
    const seen = new Set<string>();
    for (const s of chats ?? []) {
      seen.add(s.id);
      out.push({ id: s.id, title: sessionTitle(s), summary: log.get(s.id)?.summary ?? null, at: Math.max(sessionTime(s), log.get(s.id)?.updatedAt ?? 0) });
    }
    for (const l of w.log) if (!seen.has(l.sessionId)) out.push({ id: l.sessionId, title: l.title ?? t("untitled"), summary: l.summary, at: l.updatedAt });
    return out.sort((a, b) => b.at - a.at);
  }, [chats, w.log, t]);
  return (
    <Card data-testid="ws-chats" className="overflow-hidden">
      <div className="wks-card-head"><h2>{t("title")}</h2></div>
      {chats === null && !rows.length && <div aria-busy="true"><SkeletonRow /><SkeletonRow /></div>}
      {chats !== null && !rows.length && <p className="wks-muted px-4 pb-4">{t("empty")}</p>}
      {rows.length > 0 && (
        <div className="vx-fade">
          {rows.map((r) => (
            <Link key={r.id} href={`/app?s=${encodeURIComponent(r.id)}`} className="group-row wks-chat" data-testid="ws-chat">
              <span className="group-title wks-chat-title"><span>{r.title}</span>{r.at > 0 && <span className="wks-chat-time">{relativeTime(r.at)}</span>}</span>
              {r.summary && <span className="group-detail wks-chat-sum">{r.summary}</span>}
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}
