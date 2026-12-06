// Harness for the software-factory UI: every state in seconds, no backend. /code.html?scene=<id>&theme=light|dark&state=<x>
// Scenes: projects, git, diff, home, cards, palette, workbench. Never shipped.
import "../../shell/src/shell.css";
import { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import en from "../messages/app/en.json";
import type { AddApi } from "@vixi/ui/components/app/code/add-project";
import { ProjectsPanel } from "@vixi/ui/components/app/code/projects-panel";
import { GitPanel } from "@vixi/ui/components/app/code/git-panel";
import { DiffViewer, ReviewChips, type DiffComment, type DiffMode } from "@vixi/ui/components/app/code/diff-viewer";
import { FileTree } from "@vixi/ui/components/app/code/file-tree";
import { ProjectHome } from "@vixi/ui/components/app/code/project-home";
import { StatusStrip } from "@vixi/ui/components/app/code/status-strip";
import { UsageMeter, TokenMeter } from "@vixi/ui/components/app/code/meters";
import { AgentModelPicker } from "@vixi/ui/components/app/code/agent-picker";
import { CodeApprovalCard, DelegationCard, PasteChip, ToolSteps, VisibilityModes, type ToolStep } from "@vixi/ui/components/app/code/cards";
import { CommandPalette, type PaletteItem } from "@vixi/ui/components/app/code/command-palette";
import { CHATS, DELEGATIONS, MODELS, PROJECTS, PROJECT_ERROR, SAMPLE_DIFF, USAGE, bigDiff, createMockGit } from "@vixi/ui/components/app/code/fixtures";
import type { ToolVisibility } from "@vixi/ui/components/app/code/types";

const q = new URLSearchParams(location.search);
const scene = q.get("scene") ?? "workbench";
const state = q.get("state") ?? "default";
const theme = q.get("theme") === "dark" ? "dark" : "light";
const html = document.documentElement;
html.dataset.theme = theme; html.classList.add("js"); html.style.colorScheme = theme;
document.body.style.background = "var(--bg)"; document.body.style.margin = "0";
const w = window as unknown as { __code: Record<string, unknown> };
w.__code = {};
const noop = async () => undefined;
const git = createMockGit();
const active = CHATS.p1[1];

function Projects() {
  const projects = state === "loading" ? null : state === "empty" ? [] : [...PROJECTS, ...(state === "error-project" ? [PROJECT_ERROR] : [])];
  return (
    <div style={{ width: 300, height: "100vh", borderInlineEnd: "1px solid var(--hairline)", background: "var(--surface-1)" }}>
      <ProjectsPanel projects={projects} error={state === "error" ? "Could not load your projects. Check your connection." : null} onRetry={noop} rows={CHATS} activeSessionId="c2" attention={1}
        onOpenChat={noop} onOpenProject={noop} onNewChat={noop} add={mockAdd()} collapsedInit={state === "collapsed" ? ["p1"] : []} />
    </div>
  );
}

function Diff({ text, mode: m0 = "unified" as DiffMode }: { text: string; mode?: DiffMode }) {
  const [mode, setMode] = useState<DiffMode>(m0);
  const [comments, setComments] = useState<DiffComment[]>(state === "comments" ? [{ id: "1", path: "src/search/tool.ts", line: 10, side: "new", text: "Reject negative prices with a clear error" }] : []);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <DiffViewer diff={state === "empty" ? "" : text} loading={state === "loading"} error={state === "error" ? "Could not read the diff. The repo is busy." : null} onRetry={noop} mode={mode} onMode={setMode} comments={comments}
          stage={{ staged: false, onFile: noop, onHunk: noop, onRevertHunk: noop }}
          onComment={(c) => setComments((x) => [...x, { ...c, id: String(x.length + 1) }])} onMeasured={(ms) => { w.__code.diffMs = ms; }} />
      </div>
      <ReviewChips comments={comments} onRemove={(id) => setComments((x) => x.filter((c) => c.id !== id))} />
    </div>
  );
}

function GitScene() {
  const api = useMemo(() => {
    const a = createMockGit();
    if (state === "loading") a.status = () => new Promise(() => undefined);
    if (state === "error") a.status = () => Promise.reject(new Error("This folder is not a git repository."));
    if (state === "clean") a.state.files = [];
    if (state === "merge") { a.state.operation = "merge"; a.state.conflicts = 2; a.state.files[0].change = "conflicted"; }
    return a;
  }, []);
  return <div style={{ width: 380, height: "100vh", borderInlineEnd: "1px solid var(--hairline)" }}><GitPanel api={api} repoId="p1-r1" repoName="page-builder" onOpenDiff={noop as never} /></div>;
}

const AP = (id: string, agent: string, kind: string, pattern: string, pathScope: string | null = null) => ({ id, agent, kind, pattern, pathScope, createdBy: "user", createdAt: new Date().toISOString() }) as never;
function Home() {
  const [p, setP] = useState(PROJECTS[0]);
  const [rules, setRules] = useState<never[] | null>(state === "loading" ? null : state === "empty" ? [] : [AP("1", "claude-code", "command", "pnpm test"), AP("2", "claude-code", "command", "pnpm --filter @vixi/ui exec vitest run --reporter=verbose"), AP("3", "codex", "edit", "*", "packages/ui/src/")]);
  return (
    <ProjectHome project={p} chats={CHATS.p1} memory={state === "empty" ? null : "# page-builder\n- Run `pnpm test` before every commit\n- Use zod for input validation\n- Decision: search ranks by keyword score first"} scripts={state === "empty" ? [] : ["setup", "dev", "test", "lint"]} choices={MODELS}
      detected={{ "claude-code": "ready", codex: "ready", opencode: "login", cursor: "missing" }} git={state === "empty" ? null : { branch: "lane/search", dirty: 6, ahead: 2, behind: 1 }}
      onPolicy={(x) => setP((c) => ({ ...c, agentPolicy: { ...c.agentPolicy, ...x } }))} onMemory={noop} onRunScript={noop} onOpenChat={noop} onNewChat={noop}
      approvals={rules} onRevokeApproval={(a) => setRules((c) => (c ?? []).filter((x: { id: string }) => x.id !== (a as { id: string }).id))} />
  );
}

function Cards() {
  const [mode, setMode] = useState<ToolVisibility>("default");
  const [ans, setAns] = useState<"once" | "project" | "decline" | null>(state === "answered" ? "project" : null);
  const steps: ToolStep[] = [
    { id: "1", label: "Read src/search/tool.ts", status: "ok", kind: "tool" }, { id: "2", label: "Edited src/search/tool.ts", detail: "+12 -2", status: "ok", kind: "edit" },
    { id: "3", label: "Ran pnpm test", detail: "1 failed", status: "failed", kind: "tool" }, { id: "4", label: "Running pnpm test again", status: "running", kind: "tool" },
    { id: "5", label: "Run the migration", status: "waiting", kind: "tool" },
  ];
  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: 16, display: "grid", gap: 12 }}>
      {DELEGATIONS.map((d) => <DelegationCard key={d.id} d={d} onStop={noop as never} onRetry={noop as never} onMerge={noop as never} onOpen={noop as never} />)}
      <CodeApprovalCard agent="claude-code" what="Run the database migration" detail={"pnpm db:migrate\n# adds products.search_rank"} project="page-builder" onDecide={(d) => setAns(d.choice)} answered={ans} />
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <PasteChip text={"2026-11-23T10:00:00 INFO boot\n".repeat(3000)} onRemove={noop as never} /><PasteChip text={"Traceback (most recent call last):\n  File \"a.py\", line 3, in <module>\n".repeat(900)} onRemove={noop as never} />
      </div>
      <VisibilityModes value={mode} onChange={setMode} />
      <ToolSteps steps={steps} mode={mode} />
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <TokenMeter data={{ used: 148_000, limit: 200_000, cached: 120_000, pinned: 6_000, dropped: "Tool output from 14 file reads and two test runs; the plan and constraints were kept." }} />
        <AgentModelPicker choices={MODELS} value="claude-code:sonnet" onChange={noop as never} />
      </div>
      <UsageMeter entries={USAGE} />
    </div>
  );
}

function PaletteScene() {
  const items: PaletteItem[] = [
    { id: "a1", group: "action", label: "New chat in shopify-page-builder", icon: "plus", shortcut: "⌘⇧O", run: noop as never },
    { id: "a2", group: "action", label: "Commit staged changes", icon: "check", shortcut: "⌘↵", run: noop as never },
    { id: "a3", group: "action", label: "Open git panel", icon: "code", shortcut: "⌘⇧G", run: noop as never },
    { id: "a4", group: "action", label: "Switch agent", icon: "sparkle", run: noop as never },
    ...PROJECTS.map((p) => ({ id: p.id, group: "project" as const, label: p.name, icon: "folder", run: noop as never })),
    ...Object.values(CHATS).flat().map((r) => ({ id: r.chat.sessionId, group: "chat" as const, label: r.chat.title ?? "", hint: r.subtitle ?? undefined, icon: "chat", run: noop as never })),
    { id: "b1", group: "branch", label: "lane/search", icon: "code", run: noop as never }, { id: "f1", group: "file", label: "src/search/tool.ts", icon: "file", run: noop as never },
  ];
  return <CommandPalette open items={items} onClose={() => undefined} />;
}

function Workbench() {
  const [open, setOpen] = useState(state === "palette");
  const [tab, setTab] = useState<"git" | "files">("git");
  const [mode, setMode] = useState<DiffMode>("unified");
  const [comments, setComments] = useState<DiffComment[]>([]);
  const phone = innerWidth < 700;
  const panel = tab === "git" ? <GitPanel api={git} repoId="p1-r1" repoName="page-builder" activePath="src/search/tool.ts" onOpenDiff={noop as never} /> : <FileTree api={git} repoId="p1-r1" onOpen={noop as never} activePath="src/search/tool.ts" />;
  const t0 = useRef(performance.now());
  void t0;
  return (
    <div style={{ display: "grid", gridTemplateColumns: phone ? "1fr" : "280px minmax(0,1fr) 340px", height: "100vh", overflow: "hidden" }}>
      {!phone && <div style={{ background: "var(--surface-1)", borderInlineEnd: "1px solid var(--hairline)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ flex: 1, minHeight: 0 }}><ProjectsPanel projects={PROJECTS} rows={CHATS} activeSessionId="c2" attention={1} onOpenChat={noop} onOpenProject={noop} onNewChat={noop} add={mockAdd()} /></div>
        <UsageMeter entries={USAGE} />
      </div>}
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
        <StatusStrip project="shopify-page-builder" mode="worktree" branch="lane/search" agent="claude-code" agentWhy="Deep refactor" model="Sonnet" state="working" dirty={6} ahead={2} behind={1} cost="$0.42" tokens={{ used: 148_000, limit: 200_000, pinned: 6000 }} onStop={noop as never} />
        <div style={{ flex: 1, minHeight: 0 }}><DiffViewer diff={SAMPLE_DIFF} mode={mode} onMode={setMode} comments={comments} onComment={(c) => setComments((x) => [...x, { ...c, id: String(x.length) }])} stage={{ staged: false, onFile: noop, onHunk: noop, onRevertHunk: noop }} /></div>
        <ReviewChips comments={comments} onRemove={(id) => setComments((x) => x.filter((c) => c.id !== id))} />
      </div>
      {!phone && <div style={{ borderInlineStart: "1px solid var(--hairline)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div className="gp-tabs" role="tablist"><button role="tab" className="gp-tab" aria-selected={tab === "git"} onClick={() => setTab("git")}>Git</button><button role="tab" className="gp-tab" aria-selected={tab === "files"} onClick={() => setTab("files")}>Files</button></div>
        <div style={{ flex: 1, minHeight: 0 }}>{panel}</div>
      </div>}
      <CommandPalette open={open} onClose={() => setOpen(false)} items={[{ id: "x", group: "action", label: "New chat", icon: "plus", shortcut: "⌘⇧O", run: noop as never }, { id: "y", group: "project", label: "shopify-page-builder", icon: "folder", run: noop as never }]} />
    </div>
  );
}

const sleep = (ms: number, sig?: AbortSignal) => new Promise<void>((res, rej) => { const h = setTimeout(res, ms); sig?.addEventListener("abort", () => { clearTimeout(h); rej(Object.assign(new Error("aborted"), { name: "AbortError" })); }); });
const err = (code: string, message: string) => Object.assign(new Error(message), { code });
// A fake computer: ?computer=none|ready &native=1 &granted=0|1 &gh=connected|none|empty|error|loading|expired &clone=ok|hang|exists|access|fail &existing=1 &create=ok|exists
function mockAdd(): AddApi {
  const g = (k: string, d: string) => q.get(k) ?? d;
  const HOME = "/Users/sam";
  const FS: Record<string, { name: string; git?: boolean }[]> = {
    [HOME]: [{ name: "Desktop" }, { name: "dev" }, { name: "Documents" }, { name: "Downloads" }, { name: "notes" }],
    [`${HOME}/dev`]: [{ name: "api", git: true }, { name: "new-app" }, { name: "page-builder", git: true }, { name: "scratch" }, { name: "website", git: true }],
  };
  let granted = g("granted", "1") === "1";
  const repos = Array.from({ length: 9 }, (_, i) => ({ fullName: ["sam/page-builder", "acme/storefront", "sam/dotfiles", "acme/api-gateway", "sam/notes", "acme/design-system", "sam/blog", "acme/infra", "sam/cli-tools"][i]!, private: i % 3 === 0, description: i % 4 === 3 ? null : ["Drag-and-drop page builder for storefronts", "Customer storefront (Next.js)", "My shell and editor setup", "Edge gateway with rate limits", "Personal notes", "Components and tokens", "Blog engine", "Terraform and CI", "Small command line tools"][i]!, updatedAt: new Date(Date.now() - i * 86400000 * 3).toISOString(), cloneUrl: "https://github.com/x/y", defaultBranch: "main" }));
  const project = (name: string, path: string) => ({ ...PROJECTS[0]!, id: "new", name, repos: [{ ...PROJECTS[0]!.repos[0]!, path, name }] }) as never;
  let connected = g("gh", "connected") !== "none" && g("gh", "") !== "expired";
  return {
    computer: { state: g("computer", "ready") === "none" ? "none" : "ready", name: "Sam's MacBook Pro" },
    ...(g("native", "0") === "1" ? { pickFolder: async () => "/Users/sam/dev/page-builder" } : {}),
    home: HOME,
    browse: async (path, o) => {
      await sleep(g("browse", "") === "slow" ? 60000 : 60);
      if (!granted) throw err("not_granted", "not granted");
      if (g("browse", "") === "error") throw new Error("macOS does not let Vixi look inside that folder.");
      const p = path ?? HOME;
      const all = g("browse", "") === "empty" ? [] : (FS[p] ?? [{ name: "src" }, { name: "docs" }]);
      const dirs = all.filter((d) => (o.hidden || !d.name.startsWith(".")) && (!o.q || d.name.toLowerCase().includes(o.q.toLowerCase()))).map((d) => ({ name: d.name, path: `${p}/${d.name}`, git: !!d.git }));
      const crumbs = [{ name: "~", path: HOME }, ...p.slice(HOME.length).split("/").filter(Boolean).map((n, i, a) => ({ name: n, path: `${HOME}/${a.slice(0, i + 1).join("/")}` }))];
      return { root: HOME, home: HOME, path: p, parent: p === HOME ? null : p.split("/").slice(0, -1).join("/"), crumbs, dirs, truncated: false };
    },
    grant: async () => { await sleep(150); granted = true; },
    inspect: async (path) => { await sleep(250); return path.includes("new-app") ? { path, name: "new-app", vcs: "none" as const, branch: null, stacks: [], empty: true } : { path, name: path.split("/").pop()!, vcs: "git" as const, branch: "main", stacks: ["TypeScript (pnpm)", "next", "react"], empty: false }; },
    existing: (path) => (g("existing", "0") === "1" && path.includes("page-builder") ? PROJECTS[0]! : null),
    github: {
      status: async () => { await sleep(200); return connected; },
      repos: async (qq) => { const m = g("gh", "connected"); await sleep(m === "loading" ? 60000 : 350); if (m === "expired") throw err("reauth_required", "GitHub needs you to reconnect (Connections > GitHub)."); if (m === "error") throw new Error("GitHub is not answering (502). Try again in a minute."); if (m === "empty") return []; return repos.filter((r) => r.fullName.includes(qq)); },
      connect: async () => { await sleep(500); connected = true; },
    },
    openFolder: async (path) => { await sleep(300); return project(path.split("/").pop()!, path); },
    clone: async (_u, dir, sig) => {
      const m = g("clone", "ok"); await sleep(m === "hang" ? 600000 : 900, sig);
      if (m === "exists") throw err("exists", "exists"); if (m === "access") throw err("not_granted", "no"); if (m === "fail") throw new Error("fatal: repository not found");
      return project("page-builder", `${dir}/page-builder`);
    },
    createProject: async (_p, name) => { await sleep(400); if (g("create", "ok") === "exists") throw err("exists", "exists"); return project(name, `${HOME}/dev/${name}`); },
    recent: g("recent", "1") === "1" ? [`${HOME}/dev/page-builder`, `${HOME}/dev/api`, `${HOME}/notes`] : [],
    pair: noop as never,
    onDone: (p) => { (window as unknown as { __code: Record<string, unknown> }).__code.done = (p as { name: string }).name; },
  };
}
const AddScene = () => <div style={{ width: innerWidth < 700 ? "100%" : 300, height: "100vh", borderInlineEnd: "1px solid var(--hairline)", background: "var(--surface-1)" }}><ProjectsPanel projects={q.get("empty") === "1" ? [] : PROJECTS} rows={CHATS} onOpenChat={noop} onOpenProject={noop} onNewChat={noop} add={mockAdd()} /></div>;

const SCENES: Record<string, () => React.ReactNode> = {
  add: () => <AddScene />, projects: () => <Projects />, git: () => <GitScene />, diff: () => <Diff text={SAMPLE_DIFF} mode={(q.get("mode") as DiffMode) ?? "unified"} />,
  bigdiff: () => <Diff text={bigDiff(Number(q.get("files") ?? 60), Number(q.get("per") ?? 120))} mode={(q.get("mode") as DiffMode) ?? "unified"} />,
  home: () => <Home />, cards: () => <Cards />, palette: () => <PaletteScene />, workbench: () => <Workbench />,
  files: () => <div style={{ width: 320, height: "100vh" }}><FileTree api={git} repoId="p1-r1" onOpen={noop as never} /></div>,
};
createRoot(document.getElementById("root")!).render(<I18nProvider locale="en" messages={en as unknown as Messages}>{(SCENES[scene] ?? SCENES.workbench)()}</I18nProvider>);
