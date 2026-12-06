"use client";
// Notifications on/off for one chat, project or workspace (docs/NOTIFICATIONS.md): a menu item (chat ⋯, workspace ⋯) and
// a row with a switch (project home). Each sets that scope's own override; the most specific one set wins over Settings.
import { notifyScopeOn, type NotifyTarget } from "@hermes/protocol";
import { useT } from "../i18n/provider";
import { useNotifyPrefs } from "../../lib/notify-prefs";
import { Toggle } from "../ui";
import { useApp, useAppOptional } from "./app-root";
import { Icon } from "./icons";
import type { ContextMenuItem } from "./modals";

type Scope = "chat" | "project" | "workspace";

function useScopeNotify(client: Parameters<typeof useNotifyPrefs>[0], scope: Scope) {
  const { prefs, store } = useNotifyPrefs(client);
  const target = (id: string, workspaceId?: string | null): NotifyTarget =>
    scope === "chat" ? { sessionId: id, workspaceId: workspaceId ?? null, projectId: store.projectOf(id) } : scope === "project" ? { projectId: id } : { workspaceId: id };
  return { prefs, store, on: (id: string, workspaceId?: string | null) => notifyScopeOn(prefs, target(id, workspaceId)).on };
}

/** The ⋯ menu item for a chat or workspace: "Turn off notifications" / "Turn on notifications", then a short toast. */
export function useScopeNotifyItem(scope: Scope): (id: string, workspaceId?: string | null) => ContextMenuItem {
  const t = useT("app.notifyScope");
  const { client, toast } = useApp();
  const { store, on } = useScopeNotify(client, scope);
  return (id, workspaceId) => {
    const isOn = on(id, workspaceId);
    return {
      id: "notify", testid: `menu-notify-${scope}`, label: isOn ? t("turnOff") : t("turnOn"), icon: <Icon name="bell" className="size-4" />,
      onSelect: () => void store.set({ scope, id, on: !isOn }).then(
        () => toast(t(`${scope}.${isOn ? "off" : "on"}`), "success", { key: "notify-scope" }),
        () => toast(t("failed"), "error"),
      ),
    };
  };
}

/** The project home's switch (nothing outside the app shell, e.g. the UI harness). */
export function ProjectNotifyToggle({ projectId }: { projectId: string }) {
  const app = useAppOptional();
  return app ? <ProjectNotifyToggleIn projectId={projectId} app={app} /> : null;
}
function ProjectNotifyToggleIn({ projectId, app }: { projectId: string; app: NonNullable<ReturnType<typeof useAppOptional>> }) {
  const t = useT("app.notifyScope");
  const { prefs, store, on } = useScopeNotify(app.client, "project");
  const isOn = on(projectId);
  return (
    <section className="card ph-card" aria-label={t("projectTitle")} data-testid="project-notify">
      <h2>{t("projectTitle")}</h2>
      <div className="ph-agent">
        <Icon name="bell" className="size-5" />
        <span><b>{t("projectRow")}</b><small>{t("projectHint")}</small></span>
        <Toggle checked={isOn} disabled={!prefs} label={t("projectRow")}
          onChange={(v) => void store.set({ scope: "project", id: projectId, on: v }).catch(() => app.toast(t("failed"), "error"))} />
      </div>
    </section>
  );
}
