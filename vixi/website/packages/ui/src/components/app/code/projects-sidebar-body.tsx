"use client";
// The Code panel next to the rail on the real backend: ProjectsPanel fed by control's projects REST.
import { useRouter, useSearchParams } from "../../../platform/router";
import { ProjectsPanel } from "./projects-panel";
import { setPendingProject, useFactory, usePendingProject } from "./factory";
import { useAddApi } from "./use-add-api";
import { useSidebarOptional } from "../side";

export default function ProjectsSidebarBody() {
  const f = useFactory();
  const router = useRouter();
  const { api, dialogs } = useAddApi();
  const sp = useSearchParams();
  const side = useSidebarOptional();
  // On a phone the panel is the menu: picking something closes it. Opening the project already shown changes no address,
  // so the shell's close-on-navigation would leave the menu over the page.
  const go = (href: string) => { if (side && !side.desktop) side.setOpen(false); router.push(href); };
  const sid = sp.get("s");
  const pending = usePendingProject();
  const activeProjectId = (sid && f.projects?.find((p) => f.rows[p.id]?.some((r) => r.chat.sessionId === sid))?.id) || (!sid ? pending?.projectId : null) || null;
  return (
    <div className="side-projects" data-testid="projects-section">
      <ProjectsPanel activeProjectId={activeProjectId} activeSessionId={sid} projects={f.projects} error={f.error} onRetry={() => void f.refresh()} rows={f.rows} maxRows={6} quietEmpty openAdd={sp.get("add") === "1"}
        onOpenChat={(r) => go(`/app?s=${r.chat.sessionId}`)}
        onOpenProject={(p) => go(`/app/code?project=${p.id}`)}
        onNewChat={(p) => { if (p) setPendingProject({ projectId: p.id, repoId: p.repos[0]?.id ?? null }); go("/app"); }}
        add={api} />
      {dialogs}
    </div>
  );
}
