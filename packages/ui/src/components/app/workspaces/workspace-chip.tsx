"use client";
// Chat header chip (workspaces contract §D4), next to the device chips: the chat's workspace (emoji + name). Click → open
// the workspace, move to another, remove, new workspace. A chat in none gets a quiet "Add to workspace" chip. A new chat
// started inside a workspace (`/app?ws=`) shows that workspace before its first message (`pendingId`).
import { useState } from "react";
import type { SessionWorkspace } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { workspaceHref } from "../../../lib/workspaces-ui";
import { useRouter } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { cx } from "../../ui";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { ContextMenu, type ContextMenuItem, type ContextMenuPoint } from "../modals";
import { MoveToWorkspaceMenu } from "./move-to-workspace";
import { useSessionWorkspace, useWorkspaces } from "./use-workspaces";
import { WorkspaceDialog } from "./workspace-dialog";
import { WorkspaceMark } from "./workspace-mark";
import "./ws.css";

const below = (el: HTMLElement): ContextMenuPoint => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 6 }; };

export function WorkspaceChip({ sessionId, fromRow, pendingId, onClearPending, className }: {
  sessionId: string | null; fromRow?: SessionWorkspace | null; pendingId?: string | null; onClearPending?: () => void; className?: string;
}) {
  const t = useT("app.workspaces");
  const router = useRouter();
  const { toast } = useApp();
  const { store, state } = useWorkspaces();
  const assigned = useSessionWorkspace(sessionId, fromRow);
  const pending = !sessionId && pendingId ? state.list?.find((w) => w.id === pendingId) ?? null : null;
  const ws = sessionId ? assigned : pending ? { id: pending.id, name: pending.name, emoji: pending.emoji, color: pending.color, addedBy: "user" as const } : null;
  const [menu, setMenu] = useState<ContextMenuPoint | null>(null);
  const [move, setMove] = useState<ContextMenuPoint | null>(null);
  const [creating, setCreating] = useState(false);
  if (!sessionId && !pending) return null;

  const items: ContextMenuItem[] = ws ? [
    { id: "ws-open", label: t("chip.open"), icon: <Icon name="external" className="size-4" />, onSelect: () => router.push(workspaceHref(ws.id)) },
    ...(sessionId ? [
      { id: "ws-move", label: t("chip.move"), icon: <Icon name="folder" className="size-4" />, onSelect: () => setMove(menu) },
      { id: "ws-remove", label: t("removeFromWorkspace"), icon: <Icon name="x" className="size-4" />, onSelect: () => void store.moveSession(sessionId, null).then(() => toast(t("removed"), "success", { key: "ws-move" }), (e) => toast(errorMessage(e), "error")) },
      { id: "wks-new", label: t("newWorkspaceEllipsis"), icon: <Icon name="plus" className="size-4" />, separator: true, onSelect: () => setCreating(true) },
    ] : [
      { id: "ws-clear", label: t("chip.notInWorkspace"), icon: <Icon name="x" className="size-4" />, onSelect: () => onClearPending?.() },
    ]),
  ] : [];

  return (
    <>
      {ws ? (
        <button type="button" className={cx("chip wks-chip vx-fade", className)} aria-haspopup="menu" aria-expanded={!!menu} data-testid="ws-chip"
          aria-label={t("chip.label", { name: ws.name })} title={t("chip.label", { name: ws.name })} onClick={(e) => setMenu(menu ? null : below(e.currentTarget))}>
          {ws.emoji ? <WorkspaceMark emoji={ws.emoji} color={ws.color} size="sm" /> : <Icon name="folder" className="size-4" />}
          <span>{ws.name}</span>
          <svg viewBox="0 0 10 10" className="chip-caret" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 3.75 5 6.75l3-3" /></svg>
        </button>
      ) : (
        <button type="button" className={cx("chip wks-chip wks-chip-add vx-fade", className)} aria-haspopup="menu" aria-expanded={!!move} data-testid="ws-chip-add"
          onClick={(e) => setMove(move ? null : below(e.currentTarget))}>
          <Icon name="plus" className="size-4" /><span>{t("chip.add")}</span>
        </button>
      )}
      <ContextMenu at={menu} items={items} label={t("chip.menu")} onClose={() => setMenu(null)} />
      <MoveToWorkspaceMenu at={move} sessionId={sessionId} current={ws} onClose={() => setMove(null)} />
      <WorkspaceDialog open={creating} onClose={() => setCreating(false)} sessionIds={sessionId ? [sessionId] : undefined} />
    </>
  );
}
