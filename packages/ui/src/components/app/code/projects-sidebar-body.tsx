"use client";
// The Projects section of the sidebar on the real backend: ProjectsPanel fed by control's projects REST.
import { useRouter, useSearchParams } from "../../../platform/router";
import { ProjectsPanel } from "./projects-panel";
import { setPendingProject, useFactory, usePendingProject } from "./factory";
import { useAddApi } from "./use-add-api";

export default function ProjectsSidebarBody() {
  const f = useFactory();
  const router = useRouter();
  const { api, dialogs } = useAddApi();
  const sid = useSearchParams().get("s");
  const pending = usePendingProject();
  const activeProjectId = (sid && f.projects?.find((p) => f.rows[p.id]?.some((r) => r.chat.sessionId === sid))?.id) || (!sid ? pending?.projectId : null) || null;
  return (
    <div className="side-projects" data-testid="projects-section">
      <ProjectsPanel activeProjectId={activeProjectId} activeSessionId={sid} projects={f.projects} error={f.error} onRetry={() => void f.refresh()} rows={f.rows} maxRows={4} quietEmpty
        onOpenChat={(r) => router.push(`/app?s=${r.chat.sessionId}`)}
        onOpenProject={(p) => router.push(`/app/code?project=${p.id}`)}
        onNewChat={(p) => { if (p) setPendingProject({ projectId: p.id, repoId: p.repos[0]?.id ?? null }); router.push("/app"); }}
        add={api} />
      {dialogs}
    </div>
  );
}
