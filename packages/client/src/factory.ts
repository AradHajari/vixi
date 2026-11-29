// Software factory client: projects REST (docs/proposals/FACTORY-API.md), GitHub (/v1/github/*), the instance's coding routes
// (context meter, model picker, big pastes) and the computer bridge (sidecar ops `projects.*` / `git.*` and `coder.run`
// events through the node's loopback bridge, python/hermes_node factory_bridge.py). Types live in the UI (code/types.ts).
type Req = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
const enc = encodeURIComponent;
const j = (method: string, json?: unknown): RequestInit & { json?: unknown } => ({ method, json });

export interface BridgeConfig { url: string; token: string }
/** `projects.computer_id` of a project on the Vixi cloud computer (control services/projects.ts CLOUD_COMPUTER). */
export const CLOUD_COMPUTER = "cloud";
export class BridgeError extends Error { constructor(public code: string, message: string) { super(message); } }
export interface CoderEvent { v?: number; seq?: number; run_id?: string; agent?: string; type: string; [k: string]: unknown }

export class FactoryApi {
  private bridge: BridgeConfig | null = null;
  constructor(private api: Req, private edge: Req, private f: () => typeof fetch) {}

  // ---- projects
  projects = {
    list: (archived = false) => this.api<{ projects: unknown[] }>(`/v1/projects${archived ? "?archived=1" : ""}`),
    create: (body: unknown) => this.api<{ project: unknown }>("/v1/projects", j("POST", body)),
    get: (id: string) => this.api<{ project: unknown }>(`/v1/projects/${enc(id)}`),
    patch: (id: string, body: unknown) => this.api<{ project: unknown }>(`/v1/projects/${enc(id)}`, j("PATCH", body)),
    remove: (id: string) => this.api<{ ok: true }>(`/v1/projects/${enc(id)}`, j("DELETE")),
    addRepo: (id: string, body: unknown) => this.api<{ project: unknown }>(`/v1/projects/${enc(id)}/repos`, j("POST", body)),
    removeRepo: (id: string, repoId: string) => this.api<{ project: unknown }>(`/v1/projects/${enc(id)}/repos/${enc(repoId)}`, j("DELETE")),
    memory: (id: string) => this.api<{ memory: { text: string; version: number; updatedAt: string; updatedBy: string } }>(`/v1/projects/${enc(id)}/memory`),
    putMemory: (id: string, text: string, expectedVersion?: number) => this.api<{ memory: { text: string; version: number } }>(`/v1/projects/${enc(id)}/memory`, j("PUT", { text, expectedVersion })),
    detectMemory: (id: string, text: string) => this.api<{ memory: { text: string; version: number } }>(`/v1/projects/${enc(id)}/memory/detect`, j("POST", { text })),
    approvals: (id: string) => this.api<{ approvals: unknown[] }>(`/v1/projects/${enc(id)}/approvals`),
    addApproval: (id: string, body: unknown) => this.api<{ approval: unknown }>(`/v1/projects/${enc(id)}/approvals`, j("POST", body)),
    removeApproval: (id: string, approvalId: string) => this.api<{ ok: true }>(`/v1/projects/${enc(id)}/approvals/${enc(approvalId)}`, j("DELETE")),
    chats: (id: string) => this.api<{ chats: unknown[] }>(`/v1/projects/${enc(id)}/chats`),
    setSessionProject: (sessionId: string, body: { projectId: string | null; repoId?: string; mode?: string }) => this.api<{ sessionId: string; project: unknown; chat: unknown }>(`/v1/sessions/${enc(sessionId)}/project`, j("PUT", body)),
    recordWorktree: (id: string, sessionId: string, body: unknown) => this.api<{ chat: unknown }>(`/v1/projects/${enc(id)}/chats/${enc(sessionId)}/worktree`, j("PUT", body)),
    importGithub: (body: { url: string; computerId?: string; target?: "cloud" | "computer"; destDir?: string; branch?: string; name?: string }) => this.api<{ project: unknown; clone: { op: string; url: string; dest: string; branch?: string; authHeader?: string } }>("/v1/projects/import-github", j("POST", body)),
    cloneResult: (id: string, body: unknown) => this.api<{ project: unknown }>(`/v1/projects/${enc(id)}/clone-result`, j("POST", body)),
  };

  // ---- GitHub
  github = {
    status: () => this.api<{ connected: boolean }>("/v1/github/status"),
    repos: (q = "", page = 1) => this.api<{ repos: { fullName: string; private: boolean; description: string | null; updatedAt: string; cloneUrl: string; defaultBranch: string }[] }>(`/v1/github/repos?page=${page}${q.trim() ? `&q=${enc(q.trim())}` : ""}`),
    pulls: (owner: string, repo: string, state = "open") => this.api<{ pulls: unknown[] }>(`/v1/github/repos/${enc(owner)}/${enc(repo)}/pulls?state=${state}`),
    pull: (owner: string, repo: string, n: number) => this.api<{ pull: unknown }>(`/v1/github/repos/${enc(owner)}/${enc(repo)}/pulls/${n}`),
    createPull: (owner: string, repo: string, body: { title: string; head: string; base: string; body?: string; draft?: boolean }) => this.api<{ pull: unknown }>(`/v1/github/repos/${enc(owner)}/${enc(repo)}/pulls`, j("POST", body)),
    ci: (owner: string, repo: string, ref: string) => this.api<{ state: string; checks: unknown[] }>(`/v1/github/repos/${enc(owner)}/${enc(repo)}/ci?ref=${enc(ref)}`),
    /** A one-shot https credential for a push or pull on the cloud computer (never stored there). */
    credential: (url: string) => this.api<{ cloneUrl: string; authHeader?: string }>("/v1/github/git-credential", j("POST", { url })),
    meters: () => this.api<{ meters: unknown[] }>("/v1/usage/meters"),
  };

  // ---- the instance's coding routes 
  coding = {
    models: () => this.edge<unknown>("/u/hermes-cloud/coding-models"),
    context: (sessionId: string) => this.edge<unknown>(`/u/hermes-cloud/sessions/${enc(sessionId)}/context`),
    /** A paste over 32 KiB: the instance saves it and returns the stub that goes into the message (paste_to_attachment). */
    paste: (text: string, name = "paste") => this.edge<{ text: string; path: string | null }>("/u/hermes-cloud/paste", j("POST", { text, name })),
  };

  // ---- the computer bridge
  setBridge(cfg: BridgeConfig | null): void {
    this.bridge = cfg ? { url: cfg.url.replace(/\/$/, ""), token: cfg.token } : null;
  }
  get bridged(): boolean { return this.bridge !== null; }

  async ping(): Promise<boolean> {
    if (!this.bridge) return false;
    try { return (await this.f()(`${this.bridge.url}/ping`)).ok; } catch { return false; }
  }

  /** One sidecar op on the connected computer. Throws BridgeError with the op's plain message. */
  async op<T = unknown>(op: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    if (!this.bridge) throw new BridgeError("no_computer", "No computer is connected. Open Vixi on the computer that has this project.");
    let res: Response;
    try {
      res = await this.f()(`${this.bridge.url}/op`, { method: "POST", signal, headers: { authorization: `Bearer ${this.bridge.token}`, "content-type": "application/json" }, body: JSON.stringify({ op, ...args }) });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new BridgeError("offline", "This computer is not reachable right now.");
    }
    const body = (await res.json().catch(() => ({}))) as { result?: T & { error?: string }; error?: { code: string; message: string } };
    if (!res.ok || body.error) throw new BridgeError(body.error?.code ?? "error", body.error?.message ?? "That did not work.");
    const r = body.result as (T & { error?: string }) | undefined;
    if (r && typeof r === "object" && typeof (r as { error?: unknown }).error === "string") throw new BridgeError("op_failed", (r as { error: string }).error);
    return r as T;
  }

  /** One op on the Vixi cloud computer (the person's own instance, through the edge): the same ops as `op`, confined to its workspace. */
  async cloudOp<T = unknown>(op: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    let body: { result?: T & { error?: string } };
    try { body = await this.edge<{ result?: T & { error?: string } }>("/u/hermes-cloud/factory/op", { method: "POST", json: { op, ...args }, signal }); }
    catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      const c = e as { code?: string; message?: string };
      throw new BridgeError(c.code ?? "error", c.message || "The Vixi cloud computer did not answer. Try again in a moment.");
    }
    const r = body.result;
    if (r && typeof r === "object" && typeof (r as { error?: unknown }).error === "string") throw new BridgeError("op_failed", (r as { error: string }).error);
    return r as T;
  }
  /** The op on the computer that holds the project: the cloud computer or the paired one. */
  opOn<T = unknown>(cloud: boolean, op: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    return cloud ? this.cloudOp<T>(op, args, signal) : this.op<T>(op, args, signal);
  }

  /** Runs a coding agent on the computer; every event arrives in order. Resolves with the run's result. */
  async coderRun(args: { agent: string; prompt: string; cwd: string; model?: string | null; mode?: string }, onEvent: (e: CoderEvent) => void, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.bridge) throw new BridgeError("no_computer", "No computer is connected.");
    const res = await this.f()(`${this.bridge.url}/coder/run`, { method: "POST", signal, headers: { authorization: `Bearer ${this.bridge.token}`, "content-type": "application/json" }, body: JSON.stringify(args) });
    if (!res.ok || !res.body) { const b = (await res.json().catch(() => ({}))) as { error?: { message?: string } }; throw new BridgeError("run_failed", b.error?.message ?? "The coding agent could not start."); }
    const rd = res.body.getReader(), dec = new TextDecoder();
    let buf = "", result: Record<string, unknown> = {};
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, i).replace(/^data: /, ""); buf = buf.slice(i + 2);
        try {
          const ev = JSON.parse(line) as CoderEvent;
          if (ev.type === "bridge.done") result = (ev.result as Record<string, unknown>) ?? {};
          else onEvent(ev);
        } catch { /* a partial frame */ }
      }
    }
    return result;
  }
  coderApprove(runId: string, id: string, decision: string) { return this.post("/coder/approve", { run_id: runId, id, decision }); }
  coderCancel(runId: string) { return this.post("/coder/cancel", { run_id: runId }); }
  private async post(path: string, body: unknown): Promise<unknown> {
    if (!this.bridge) throw new BridgeError("no_computer", "No computer is connected.");
    return (await this.f()(`${this.bridge.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${this.bridge.token}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  }
}
