"use client";
// The project workbench (route /app/code?project=<id>): project home, the Git and Files panels, the diff, the command
// palette and "run a coding agent here" - all on the real backend (control REST + the computer's sidecar ops).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link, { useRouter, useSearchParams } from "../../../platform/router";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { SidebarToggle } from "../side";
import { Icon } from "../icons";
import { Empty, Spinner } from "../../ui";
import { ProjectAgentSwitches } from "../agents/project-switches";
import { useAgentsApi, useAgents } from "../agents/use-agents";
import { useAgentController } from "../agents/controller";
import type { AgentKey } from "../agents/types";
import { CommandPalette, SHORTCUTS, matchShortcut, type PaletteItem } from "./command-palette";
import { CoderRunPanel } from "./coder-run";
import { parseDiff, hunkPatch, type DiffFile } from "./diff-core";
import { DiffViewer, ReviewChips, type DiffComment, type DiffMode } from "./diff-viewer";
import { FileTree } from "./file-tree";
import { setPendingProject, useFactory } from "./factory";
import { getHost } from "../../../platform/host";
import { askConfirm } from "../../../lib/confirm";
import { failText, projectHost } from "./logic";
import { GitPanel } from "./git-panel";
import { ProjectHome } from "./project-home";
import { AddProjectDialog } from "./add-project";
import { useAddApi } from "./use-add-api";
import { UsageMeter } from "./meters";
import type { AgentId, GitStatus, ModelChoice, Project, ProjectApproval, UsageEntry } from "./types";
import "./code.css";

type Tab = "home" | "diff";
function useNarrow(): boolean {
  const [n, setN] = useState(false);
  useEffect(() => { const m = window.matchMedia("(max-width: 899px)"); const f = () => setN(m.matches); f(); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  return n;
}

export function CodePage() {
  const t = useT("app.code.projects");
  const f = useFactory();
  const sp = useSearchParams();
  const pid = sp.get("project");
  const project = f.projects?.find((p) => p.id === pid) ?? null;
  const router = useRouter();
  // The rail's Code opens /app/code: go on to the first project (keeping ?add=1, the ⌘O request).
  const first = !pid ? f.projects?.[0]?.id : undefined;
  useEffect(() => { if (first) router.replace(`/app/code?project=${first}${sp.get("add") === "1" ? "&add=1" : ""}`); }, [first]); // eslint-disable-line react-hooks/exhaustive-deps
  if (f.projects === null || first) return <div className="grid h-full place-items-center"><Spinner /></div>;
  if (!pid) return <NoProjects />;
  if (!project) return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div><SidebarToggle /><p className="text-muted">{t("projectError")}</p><Link href="/app" className="btn btn-secondary btn-sm mt-3">{t("startChat")}</Link></div>
    </div>
  );
  return <Workbench key={project.id} project={project} />;
}

/** Code before the first project: one line and the Add a project flow. */
function NoProjects() {
  const t = useT("app.code.projects");
  const { api, dialogs } = useAddApi();
  const [adding, setAdding] = useState(false);
  return (
    <div className="grid h-full place-items-center p-6">
      <Empty icon={<Icon name="folder" />} title={t("emptyPage")} action={<button type="button" className="btn btn-primary" data-testid="code-add-first" onClick={() => setAdding(true)}>{t("addTitle")}</button>}>{t("addLead")}</Empty>
      <AddProjectDialog open={adding} onClose={() => setAdding(false)} api={api} />
      {dialogs}
    </div>
  );
}

function Workbench({ project }: { project: Project }) {
  const sp = useSearchParams();
  const t = useT("app.code");
  const tn = useT("app.nav.items");
  const tc = useT("app.common");
  const f = useFactory();
  const { client, toast } = useApp();
  // A failure in the app's words, with the way on: Retry runs the same thing again.
  const say = (e: unknown, key: string) => failText(e, t(key), { offline: t("errors.offline"), noComputer: t("factory.noComputer") });
  const sayRef = useRef(say);
  sayRef.current = say;
  const failed = (e: unknown, key: string, again: () => void) => toast(say(e, key), "error", { ms: 12_000, action: { label: tc("retry"), onClick: again } });
  const router = useRouter();
  const { api: addApi, dialogs: addDialogs } = useAddApi();
  const [addingFolder, setAddingFolder] = useState(false);
  const narrow = useNarrow();
  const [tab, setTab] = useState<Tab>("home");
  const [side, setSide] = useState<"git" | "files">("git");
  const [phonePane, setPhonePane] = useState<"main" | "git" | "files">("main");
  const [repoId, setRepoId] = useState(project.repos[0]?.id ?? "");
  const repo = project.repos.find((r) => r.id === repoId) ?? project.repos[0];
  const [diffSel, setDiffSel] = useState<{ path: string; staged: boolean } | null>(null);
  const [diff, setDiff] = useState<{ text: string; loading: boolean; error: string | null }>({ text: "", loading: false, error: null });
  const [mode, setMode] = useState<DiffMode>("unified");
  const [comments, setComments] = useState<DiffComment[]>([]);
  const [tick, setTick] = useState(0);
  const [palette, setPalette] = useState(false);
  const [memory, setMemory] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ProjectApproval[] | null>(null);
  const [scripts, setScripts] = useState<string[]>([]);
  const [choices, setChoices] = useState<ModelChoice[]>([]);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [usage, setUsage] = useState<UsageEntry[] | null>(null);
  const agentsApi = useAgentsApi();
  const [agents] = useAgents(agentsApi);

  const bump = useCallback(() => setTick((n) => n + 1), []);
  const [diffTick, setDiffTick] = useState(0);   // the git panel stages / commits on its own: the open diff re-reads after each
  const onGitChanged = useCallback((s: GitStatus) => { setStatus(s); setDiffTick((n) => n + 1); }, []);
  useEffect(() => { void f.fx.projects.approvals(project.id).then((r) => setApprovals(r.approvals as ProjectApproval[]), () => setApprovals([])); }, [f.fx, project.id]);
  useEffect(() => { void f.fx.projects.memory(project.id).then((m) => setMemory(m.memory.text || null), () => setMemory(null)); }, [f.fx, project.id]);
  useEffect(() => {
    if (!(f.computer || project.computerId === "cloud") || !repo) return;
    void f.fx.opOn<{ scripts?: Record<string, string> }>(project.computerId === "cloud", "projects.vixi_json", { repo: repo.path }).then((r) => setScripts(Object.keys(r.scripts ?? {})), () => undefined);
  }, [f.fx, f.computer, repo, project.computerId]);
  useEffect(() => {
    void f.fx.coding.models().then((r) => {
      const opts = (r as { options?: Array<{ id: string; agent: string; label: string; payer: string; cost: string | null; default?: boolean }> }).options ?? [];
      setChoices(opts.map((o): ModelChoice => ({ id: o.id, label: o.label, agent: (o.agent === "vixi" ? "hermes" : o.agent.startsWith("byok") ? "hermes" : o.agent) as AgentId, paidBy: o.agent === "vixi" ? "vixi" : o.agent.startsWith("byok") ? "key" : "subscription", account: o.payer, cost: o.cost, available: true, isDefault: o.default === true })));
    }, () => setChoices([]));
    void f.fx.github.meters().then((m) => setUsage(m.meters as UsageEntry[]), () => setUsage(null));
  }, [f.fx]);

  // The diff of the open file.
  useEffect(() => {
    if (!diffSel || !repo) return;
    let live = true;
    setDiff({ text: "", loading: true, error: null });
    f.git.diff(repo.id, diffSel.path, { staged: diffSel.staged }).then((text) => live && setDiff({ text, loading: false, error: null }), (e: unknown) => live && setDiff({ text: "", loading: false, error: sayRef.current(e, "errors.diff") }));
    return () => { live = false; };
  }, [diffSel, repo, f.git, tick, diffTick]);

  const openDiff = useCallback((path: string, staged: boolean) => { setDiffSel({ path, staged }); setTab("diff"); setPhonePane("main"); }, []);
  const newChat = useCallback(() => { setPendingProject({ projectId: project.id, repoId: repo?.id ?? null }); router.push("/app"); }, [project.id, repo, router]);
  // A part or a file that would not stage: the diff stays on screen, a toast says so and tries again.
  const hunk = (reverse: boolean, cached: boolean) => async (file: DiffFile, i: number): Promise<void> => {
    if (!repo) return;
    try {
      await f.git.applyPatch?.(repo.id, hunkPatch(file, i), { reverse, cached });
      bump();
    } catch (e) {
      failed(e, "errors.patch", () => void hunk(reverse, cached)(file, i));
    }
  };
  const stageFile = (path: string, staged: boolean): void => {
    if (!repo) return;
    void (staged ? f.git.unstage(repo.id, [path]) : f.git.stage(repo.id, [path])).then(bump, (e: unknown) => failed(e, "errors.patch", () => stageFile(path, staged)));
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (matchShortcut(e, SHORTCUTS.palette)) { e.preventDefault(); setPalette((p) => !p); }
      else if (matchShortcut(e, SHORTCUTS.git)) { e.preventDefault(); setSide("git"); setPhonePane("git"); }
      else if (matchShortcut(e, SHORTCUTS.files)) { e.preventDefault(); setSide("files"); setPhonePane("files"); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const items: PaletteItem[] = useMemo(() => [
    { id: "new", group: "action", label: t("projects.newChatIn", { name: project.name }), icon: "plus", shortcut: "⌘⇧O", run: newChat },
    { id: "git", group: "action", label: t("home.git"), icon: "code", shortcut: "⌘⇧G", run: () => { setSide("git"); setPhonePane("git"); } },
    ...(f.projects ?? []).map((p) => ({ id: `p-${p.id}`, group: "project" as const, label: p.name, icon: "folder", run: () => router.push(`/app/code?project=${p.id}`) })),
  ], [t, project.name, newChat, f.projects, router]);

  // This computer is asked directly through the bridge (coder.detect): control's copy is only the node's last periodic report.
  const [live, setLive] = useState<Partial<Record<AgentId, "ready" | "login" | "missing">> | null>(null);
  const [liveDone, setLiveDone] = useState(false);
  const hasBridge = !!getHost().factoryBridge;
  useEffect(() => { const id = setTimeout(() => setLiveDone(true), 8000); return () => clearTimeout(id); }, []);   // the bridge never answered: show control's copy
  const [detectTick, setDetectTick] = useState(0);
  useEffect(() => {
    if (!f.computer) return;
    let on = true;
    void f.fx.op<{ agents?: Record<string, { installed: boolean; loggedIn: boolean }> }>("coder.detect").then((r) => {
      if (!on) return;
      const out: Partial<Record<AgentId, "ready" | "login" | "missing">> = {};
      for (const [id, a] of Object.entries(r.agents ?? {})) out[id as AgentId] = !a.installed ? "missing" : a.loggedIn ? "ready" : "login";
      setLive(out); setLiveDone(true);
    }, () => { if (on) setLiveDone(true); });
    return () => { on = false; };
  }, [f.fx, f.computer, detectTick]);
  // Sign in on the agents card: the tool's own login (browser, or Terminal), watched until this computer reports signed in.
  const signer = useAgentController();
  const signIn = useCallback(async (a: AgentId) => { if (a !== "hermes" && a !== "acp" && await signer.connect(a)) setDetectTick((n) => n + 1); }, [signer]);
  const detecting = hasBridge && !liveDone;
  const detected = useMemo(() => {
    if (live) return live;
    const out: Partial<Record<AgentId, "ready" | "login" | "missing">> = {};
    if (agents.state === "ready") for (const a of agents.data) out[a.id as AgentId] = !a.installed ? "missing" : a.loggedIn ? "ready" : "login";
    return out;
  }, [agents, live]);
  const [computers, setComputers] = useState<Array<{ id: string; name: string; node_id?: string | null }> | null>(null);
  const [local, setLocal] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let on = true;
    void client.computers().then(async (cs) => {
      if (!on) return;
      setComputers(cs);
      const ln = await getHost().localNode?.().catch(() => null);
      const me = ln ? cs.find((c) => c.node_id === ln.nodeId) : null;
      if (on && ln) setLocal({ id: me?.id ?? "", name: me?.name || ln.name });
    }, () => undefined);
    return () => { on = false; };
  }, [client]);
  const where = useMemo(() => projectHost(project.computerId, computers, local), [project.computerId, computers, local]);
  // Retry asks again (the same confirm), it never removes on its own.
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const removeFolderRef = useRef<(repoId: string) => Promise<void>>(async () => undefined);
  const removeProjectRef = useRef<() => Promise<void>>(async () => undefined);
  const removeFolder = useCallback(async (repoId: string) => {
    const r = project.repos.find((x) => x.id === repoId);
    if (!r) return;
    const ok = await askConfirm({ title: t("home.folders.removeTitle", { name: r.name }), body: t("home.folders.removeBody"), confirmLabel: t("home.folders.remove"), danger: true });
    if (!ok) return;
    try { await f.removeRepo(project.id, repoId); if (repoId === repoId) setRepoId(""); } catch (e) { failedRef.current(e, "errors.remove", () => void removeFolderRef.current(repoId)); }
  }, [t, project.id, project.repos, f]);
  removeFolderRef.current = removeFolder;
  const removeProject = useCallback(async () => {
    const ok = await askConfirm({ title: t("home.remove.title", { name: project.name }), body: t("home.remove.body"), confirmLabel: t("home.remove.confirm"), danger: true });
    if (!ok) return;
    try { await f.fx.projects.remove(project.id); await f.refresh(); router.push("/app"); } catch (e) { failedRef.current(e, "errors.remove", () => void removeProjectRef.current()); }
  }, [t, project.id, project.name, f, router]);
  removeProjectRef.current = removeProject;

  // The bar names the project only while the page's own title is out of sight: scrolled away, behind the diff, or behind
  // a side pane on a phone. At rest the name shows once.
  const scroller = useRef<HTMLDivElement>(null);
  const [headSeen, setHeadSeen] = useState(true);
  const homeShown = tab === "home" && (!narrow || phonePane === "main");
  useEffect(() => {
    const head = scroller.current?.querySelector(".ph-head h1");
    if (!homeShown || !head || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => setHeadSeen(es.some((e) => e.isIntersecting)), { root: scroller.current });
    io.observe(head);
    return () => { io.disconnect(); setHeadSeen(true); };
  }, [homeShown]);
  const pageTitled = homeShown && headSeen;

  const main = tab === "home" ? (
    <div className="wb-scroll" ref={scroller}>
      <ProjectHome project={project} justAdded={sp.get("added") === "1"} chats={f.rows[project.id] ?? []} memory={memory} scripts={scripts} choices={choices} detected={detected} where={where} detecting={detecting} signIn={signer.signIn} onConnect={(a) => void signIn(a)} onOpenTerminal={signer.api.openTerminal ? (a) => void signer.openTerminal(a as AgentKey) : undefined} onRemove={() => void removeProject()} onAddFolder={() => setAddingFolder(true)} onRemoveRepo={(id) => void removeFolder(id)}
        git={status ? { branch: status.branch, dirty: status.files.length, ahead: status.ahead, behind: status.behind } : null}
        onPolicy={(p) => void f.patchProject(project.id, { agentPolicy: p })}
        approvals={approvals} onRevokeApproval={(a) => void f.fx.projects.removeApproval(project.id, a.id).then(() => setApprovals((cur) => (cur ?? []).filter((x) => x.id !== a.id)), () => undefined)}
        onAddApproval={async (agent, command) => {
          try {
            const r = await f.fx.projects.addApproval(project.id, { agent, kind: "command", pattern: command });
            const row = r.approval as ProjectApproval;
            setApprovals((cur) => [...(cur ?? []).filter((x) => x.id !== row.id), row]);
            return null;
          } catch (e) { return say(e, "errors.patch"); }
        }}
        onMemory={(text) => void f.fx.projects.putMemory(project.id, text).then(() => setMemory(text))}
        onRunScript={() => undefined} onOpenChat={(r) => router.push(`/app?s=${r.chat.sessionId}`)} onNewChat={newChat} onOpenGit={() => { setSide("git"); setPhonePane("git"); }} />
      <div className="wb-block"><h3 className="wb-h">{tn("agents")}</h3><ProjectAgentSwitches policy={project.agentPolicy} onChange={(p) => void f.patchProject(project.id, { agentPolicy: p })} projectId={project.id} /></div>
      {/* A project on Vixi cloud has no computer to open Vixi on: without one the panel would only say so. */}
      {repo && (f.computer || project.computerId !== "cloud") && <CoderRunPanel project={project} repo={repo} onDone={bump} onOpenDiff={openDiff} />}
      <UsageMeter entries={usage} />
    </div>
  ) : (
    <div className="wb-diff">
      <DiffViewer diff={diff.text} loading={diff.loading} error={diff.error} onRetry={bump} mode={mode} onMode={setMode} comments={comments}
        stage={diffSel ? { staged: diffSel.staged, onFile: (p) => stageFile(p, diffSel.staged),
          onHunk: (file, i) => void hunk(diffSel.staged, true)(file, i), onRevertHunk: (file, i) => void hunk(true, false)(file, i) } : undefined}
        onComment={(c) => setComments((x) => [...x, { ...c, id: String(x.length + 1) }])} />
      <ReviewChips comments={comments} onRemove={(id) => setComments((x) => x.filter((c) => c.id !== id))} />
    </div>
  );
  void parseDiff;

  const panel = !repo ? null : !(f.computer || project.computerId === "cloud") ? (
    <div className="gp-empty" role="status" data-testid="no-computer"><Icon name="plug" className="size-6" /><p>{t("factory.noComputer")}</p></div>
  ) : side === "git" ? <GitPanel api={f.git} repoId={repo.id} repoName={repo.name} activePath={diffSel?.path} onOpenDiff={openDiff} onChanged={onGitChanged} tick={tick} />
    : <FileTree api={f.git} repoId={repo.id} onOpen={() => undefined} />;
  const tabs = (
    <div className="gp-tabs" role="tablist">
      <button role="tab" className="gp-tab" aria-selected={side === "git"} onClick={() => setSide("git")}>{t("git.title")}</button>
      <button role="tab" className="gp-tab" aria-selected={side === "files"} onClick={() => setSide("files")}>{t("files.title")}</button>
    </div>
  );

  return (
    <div className="wb" data-testid="workbench" data-narrow={narrow || undefined}>
      <AddProjectDialog open={addingFolder} onClose={() => setAddingFolder(false)} api={addApi} into={project} />
      {addDialogs}
      <header className="wb-head">
        {!narrow && <SidebarToggle />}
        <div className="wb-title" role="heading" aria-level={1} aria-hidden={pageTitled || undefined} data-hidden={pageTitled || undefined}>{project.emoji ? `${project.emoji} ` : ""}{project.name}</div>
        {project.repos.length > 1 && (
          <select className="input wb-repo" aria-label={t("home.git")} value={repo?.id} onChange={(e) => setRepoId(e.target.value)}>{project.repos.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        )}
        <span className="ss-sp" />
        {/* Overview / the open file: shown once a file's changes are open, before that there is nothing to switch between. */}
        {diffSel && (
          <div className="gp-tabs wb-tabs" role="tablist">
            <button role="tab" className="gp-tab" aria-selected={tab === "home"} onClick={() => { setTab("home"); setPhonePane("main"); }}>{t("home.overview")}</button>
            <button role="tab" className="gp-tab" aria-selected={tab === "diff"} onClick={() => { setTab("diff"); setPhonePane("main"); }} title={diffSel.path}>{diffSel.path.split("/").pop()}</button>
          </div>
        )}
        <button className="btn btn-primary btn-sm" onClick={newChat} data-testid="wb-new-chat">{t("projects.newChat")}</button>
      </header>
      <div className="wb-body">
        {(!narrow || phonePane === "main") && <main className="wb-main">{main}</main>}
        {(!narrow || phonePane !== "main") && <aside className="wb-side">{!narrow && tabs}<div className="wb-side-in">{narrow && phonePane === "files" && side !== "files" ? null : panel}</div></aside>}
      </div>
      {narrow && (
        <nav className="wb-nav" aria-label={project.name}>
          <button aria-current={phonePane === "main" && tab === "home"} onClick={() => { setTab("home"); setPhonePane("main"); }}>{t("home.overview")}</button>
          <button aria-current={phonePane === "git"} onClick={() => { setSide("git"); setPhonePane("git"); }}>{t("git.title")}</button>
          <button aria-current={phonePane === "files"} onClick={() => { setSide("files"); setPhonePane("files"); }}>{t("files.title")}</button>
        </nav>
      )}
      <CommandPalette open={palette} onClose={() => setPalette(false)} items={items} />
    </div>
  );
}
