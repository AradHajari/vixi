"use client";
// In-chat workspace notices (workspaces contract §D5): a suggestion banner ("This looks like part of Job hunt. Add it?" /
// "Make a workspace for Quantum physics? (3 related chats)") and, for automatic moves, a toast "Added to … · Undo".
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../lib/hermes";
import type { SessionWorkspace } from "@hermes/client";
import { canSuggestWorkspace, suggestionView } from "../../../lib/workspaces-ui";
import { useFactoryOptional } from "../code/factory";
import { useT } from "../../i18n/provider";
import { Spinner } from "../../ui";
import { useApp } from "../app-root";
import { Icon } from "../icons";
import { useSessionWorkspace, useWorkspaces } from "./use-workspaces";
import { WorkspaceMark } from "./workspace-mark";
import "./ws.css";

/** Never shown (nor fetched) for a chat already in a workspace or a project (`fromRow`: the session row's workspace). */
export function WorkspaceSuggestionBanner({ sessionId, fromRow }: { sessionId: string | null; fromRow?: SessionWorkspace | null }) {
  const t = useT("app.workspaces.suggest");
  const { toast } = useApp();
  const { store, state } = useWorkspaces();
  const factory = useFactoryOptional();
  const workspace = useSessionWorkspace(sessionId, fromRow);
  const allowed = canSuggestWorkspace(sessionId, workspace, Object.values(factory?.rows ?? {}).flatMap((rs) => rs.map((r) => r.chat.sessionId)));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (sessionId && allowed) void store.loadSuggestion(sessionId); }, [store, sessionId, allowed]);
  const v = sessionId && allowed ? suggestionView(state.suggestions[sessionId]) : null;
  if (!v || !sessionId) return null;
  const accept = async () => {
    setBusy(true);
    try {
      const w = await store.acceptSuggestion(sessionId);
      toast(t("added", { name: w.name }), "success", { key: "ws-move" });
    } catch (e) { toast(errorMessage(e), "error"); }
    finally { setBusy(false); }
  };
  return (
    <div className="banner wks-banner vx-fade" role="status" data-testid="ws-suggestion">
      <WorkspaceMark emoji={v.emoji ?? "📁"} color={null} size="sm" />
      <p className="banner-text">
        {v.kind === "existing"
          ? t.rich("existing", { name: v.name, b: (x) => <b>{x}</b> })
          : <>{t.rich("new", { name: v.name, b: (x) => <b>{x}</b> })}{v.related > 0 && <span className="text-muted"> {t("related", { count: v.related })}</span>}</>}
      </p>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void accept()} data-testid="ws-suggestion-accept">
        {busy && <Spinner className="size-3" />}{v.kind === "existing" ? t("add") : t("create")}
      </button>
      <button type="button" className="icon-btn icon-btn-sm" disabled={busy} aria-label={t("notNow")} title={t("notNow")} onClick={() => void store.dismissSuggestion(sessionId).catch(() => undefined)} data-testid="ws-suggestion-dismiss">
        <Icon name="x" className="size-4" />
      </button>
    </div>
  );
}

/** Toasts "Added to <name> · Undo" when Vixi moves a chat by itself (session.workspace with addedBy agent/auto). Mount once
 *  in the chat. `activeId`: only the chat on screen toasts (moves of other chats still update the list). */
export function useAutoAssignToast(activeId: string | null) {
  const t = useT("app.workspaces.suggest");
  const { toast } = useApp();
  const { store } = useWorkspaces();
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  useEffect(() => store.onAutoAssign((e) => {
    if (e.sessionId !== activeRef.current) return;
    toast(t("autoAdded", { name: e.workspace.name }), "info", {
      key: "ws-auto", ms: 8000,
      action: { label: t("undo"), onClick: () => void store.moveSession(e.sessionId, e.prev?.id ?? null).catch((x) => toast(errorMessage(x), "error")) },
    });
  }), [store, toast, t]);
}
