"use client";
// Wires the Add a project flow (add-project.tsx) to the real app: the computer bridge, control's projects and GitHub routes,
// the desktop host's folder picker and the existing GitHub connect flow.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "../../../platform/router";
import { getHost } from "../../../platform/host";
import { CLOUD_COMPUTER } from "@hermes/client";
import { useConnections } from "../../../lib/connections";
import { useConnectFlow } from "../connect-flow";
import type { AddApi, BrowseResult, GhRepo, InspectResult } from "./add-project";
import { useFactory } from "./factory";
import { samePath } from "./logic";
import type { Project } from "./types";

const CLOUD_ROOT = "/opt/data/workspaces";   // = control CLOUD_ROOT
const RECENT = "vixi:recent-folders";
function readRecent(): string[] { try { const v = JSON.parse(localStorage.getItem(RECENT) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 8) : []; } catch { return []; } }
function pushRecent(path: string): string[] { const next = [path, ...readRecent().filter((p) => p !== path)].slice(0, 8); try { localStorage.setItem(RECENT, JSON.stringify(next)); } catch { /* private mode */ } return next; }

export function useAddApi(): { api: AddApi; dialogs: ReactNode } {
  const f = useFactory();
  const router = useRouter();
  const host = getHost();
  const { list } = useConnections();
  const { connect, dialogs } = useConnectFlow();
  const [home, setHome] = useState("");
  const [recent, setRecent] = useState<string[]>(readRecent);
  // Where a new project lives: a computer when one is reachable (the desktop app itself or a paired one), else the Vixi cloud computer.
  const [pick, setPick] = useState<"cloud" | "computer" | null>(null);
  const hasComputer = f.computer || !!host.pickFolder;
  const cloud = hasComputer ? pick === "cloud" : true;
  const fx = f.fx;
  const ghConn = list?.find((c) => c.id === "github");
  const ghRef = useRef(ghConn); ghRef.current = ghConn;
  useEffect(() => { if (cloud || f.computer) void fx.opOn<{ home: string }>(cloud, "projects.browse.status").then((s) => setHome(s.home), () => undefined); }, [cloud, f.computer, fx]);
  const cp = useCallback(<T,>(op: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => fx.opOn<T>(cloud, op, args, signal), [fx, cloud]);

  // A folder chosen in the system picker changes the node's allowed folders: the desktop app restarts its bridge on the same port.
  const refreshBridge = useCallback(async () => { const h = await host.factoryBridge?.(); if (h) f.connect(h); }, [host, f]);
  const land = useCallback((p: Project, path?: string) => { if (path) setRecent(pushRecent(path)); void f.refresh(); router.push(`/app/code?project=${p.id}&added=1`); }, [f, router]);
  const existing = useCallback((path: string) => f.projects?.find((p) => (p.computerId === CLOUD_COMPUTER) === cloud && p.repos.some((r) => samePath(r.path, path, home))) ?? null, [f.projects, home, cloud]);

  const api = useMemo<AddApi>(() => ({
    computer: { state: "ready", ...(!cloud && host.kind === "desktop" ? { name: host.device.name } : {}) },
    target: { kind: cloud ? "cloud" : "computer", both: hasComputer, ...(hasComputer && host.kind === "desktop" ? { computerName: host.device.name } : {}) },
    setTarget: (k) => setPick(k),
    defaultDir: cloud ? "~" : undefined,   // "~" is the cloud workspace (home = its root)
    ...(host.pickFolder && !cloud ? { pickFolder: async () => { const p = await host.pickFolder!(); if (p) await refreshBridge(); return p; } } : {}),
    home,
    browse: (path, o) => cp<BrowseResult>("projects.browse", { ...(path ? { path } : {}), hidden: o.hidden, ...(o.q ? { q: o.q } : {}) }),
    grant: async (root) => { await cp("projects.browse.grant", root ? { root } : {}); },
    inspect: async (path) => cloud || f.computer ? cp<InspectResult>("projects.inspect", { path }) : { path, name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, vcs: "none" as const, stacks: [], empty: false },   // no computer reachable from this page (web): the path is taken as typed
    existing,
    github: {
      status: async () => (await fx.github.status()).connected,
      repos: async (q) => (await fx.github.repos(q)).repos as GhRepo[],
      connect: async () => {
        const c = ghRef.current;
        if (!c) throw new Error("GitHub is not available");
        await connect(c);
        for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 1500)); if ((await fx.github.status().catch(() => ({ connected: false }))).connected) return; }
      },
    },
    openFolder: async (path) => { const { path: real } = cloud || f.computer ? await cp<{ path: string }>("projects.adopt", { path }) : { path }; const p = existing(real) ?? await f.addPath(real, cloud); setRecent(pushRecent(real)); return p; },
    openFolders: async (paths) => { const real = await Promise.all(paths.map(async (path) => (cloud || f.computer ? (await cp<{ path: string }>("projects.adopt", { path })).path : path))); const p = await f.addPaths(real, cloud); for (const r of real) setRecent(pushRecent(r)); return p; },
    addFolder: async (project, path) => { const pc = project.computerId === CLOUD_COMPUTER; const { path: real } = pc || f.computer ? await fx.opOn<{ path: string }>(pc, "projects.adopt", { path }) : { path }; const p = await f.addRepoPath(project.id, real, pc); setRecent(pushRecent(real)); return p; },
    clone: async (url, destDir, signal) => {
      const computerId = cloud ? undefined : await f.localComputerId();
      const { project, clone } = await fx.projects.importGithub({ url, ...(cloud ? { target: "cloud" as const, destDir: destDir.startsWith("~") ? CLOUD_ROOT + destDir.slice(1) : destDir } : { destDir, ...(computerId ? { computerId } : {}) }) });
      const p = project as Project;
      try {
        const r = await cp<{ path: string; branch: string; defaultBranch: string }>("projects.clone", { url: clone.url, dest: clone.dest, branch: clone.branch, authHeader: clone.authHeader }, signal);
        await fx.projects.cloneResult(p.id, { ok: true, ...r });
        setRecent(pushRecent(r.path));
        return p;
      } catch (e) {
        if (cloud && (e as Error).name === "AbortError") await fx.cloudOp("projects.clone.cancel", { dest: clone.dest }).catch(() => undefined);   // stop git and remove the partial folder it made
        await fx.projects.remove(p.id).catch(() => undefined); throw e; }   // nothing was cloned: do not leave a project row in an error state
    },
    createProject: async (parent, name, git) => {
      const { path } = await cp<{ path: string }>("projects.mkdir", { parent: parent.startsWith("~") && home ? home + parent.slice(1) : parent, name, git });
      const { path: real } = await cp<{ path: string }>("projects.adopt", { path });
      const p = await f.addPath(real, cloud);
      setRecent(pushRecent(real));
      return p;
    },
    recent,
    pair: () => router.push("/app/devices"),
    onDone: (p) => land(p),
  }), [f, fx, cp, cloud, hasComputer, host, home, existing, recent, connect, refreshBridge, router, land]);
  return { api, dialogs };
}
