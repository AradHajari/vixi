"use client";
// "Move to workspace": a menu of the user's workspaces (the current one checked), New workspace… and Remove from workspace.
// Opened from the sidebar row menu and the header chip, at the point the first menu was opened.
import { useState } from "react";
import type { SessionWorkspace } from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { toSessionWorkspace } from "../../../lib/workspaces-ui";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { ContextMenu, type ContextMenuItem, type ContextMenuPoint } from "../modals";
import { useWorkspaces } from "./use-workspaces";
import { WorkspaceDialog } from "./workspace-dialog";
import { WorkspaceMark } from "./workspace-mark";

export function MoveToWorkspaceMenu({ at, sessionId, current, onClose, onMoved }: {
  at: ContextMenuPoint | null; sessionId: string | null; current: SessionWorkspace | null; onClose: () => void;
  onMoved?: (ws: SessionWorkspace | null) => void;
}) {
  const t = useT("app.workspaces");
  const { toast } = useApp();
  const { store, state } = useWorkspaces();
  const [creating, setCreating] = useState<string | null>(null);

  const move = async (id: string | null) => {
    if (!sessionId) return;
    try {
      const ws = await store.moveSession(sessionId, id);
      onMoved?.(ws);
      toast(ws ? t("moved", { name: ws.name }) : t("removed"), "success", { key: "ws-move" });
    } catch (e) { toast(errorMessage(e), "error"); }
  };

  const items: ContextMenuItem[] = sessionId ? [
    ...(state.list ?? []).filter((w) => !w.archived).slice(0, 12).map((w): ContextMenuItem => ({
      id: `ws-${w.id}`, testid: "ws-move-item", label: w.name, disabled: current?.id === w.id,
      icon: current?.id === w.id ? <Icon name="check" className="size-4" /> : <WorkspaceMark emoji={w.emoji} color={w.color} size="sm" />,
      onSelect: () => void move(w.id),
    })),
    { id: "wks-new", label: t("newWorkspaceEllipsis"), icon: <Icon name="plus" className="size-4" />, separator: true, onSelect: () => setCreating(sessionId) },
    ...(current ? [{ id: "ws-remove", label: t("removeFromWorkspace"), icon: <Icon name="x" className="size-4" />, onSelect: () => void move(null) }] : []),
  ] : [];

  return (
    <>
      <ContextMenu at={at} items={items} label={t("moveTo")} onClose={onClose} />
      <WorkspaceDialog
        open={!!creating} onClose={() => setCreating(null)} sessionIds={creating ? [creating] : undefined}
        onDone={(w) => { onMoved?.(toSessionWorkspace(w)); toast(t("moved", { name: w.name }), "success", { key: "ws-move" }); }}
      />
    </>
  );
}
