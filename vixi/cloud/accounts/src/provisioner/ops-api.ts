import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import Docker from "dockerode";
import type { Logger } from "pino";
import { AGENT_CONTAINER_NAME, isOpsAuthorized } from "@/lib/ops-token";
import { demux } from "./docker";
import { LABEL } from "./spec";

/**
 * The provisioner's internal ops API, for the admin console: an agent's state and resource use, a
 * logs tail, restart and stop (sleep). The web app has no Docker socket, so these go through the
 * process that owns it. It listens on the internal networks only (no published port, no Traefik
 * labels), takes the ops bearer (src/lib/ops-token.ts), and acts only on managed agent containers.
 *
 *   GET  /ops/health
 *   GET  /ops/agents/<container>            state, health, started, CPU, memory, network, PIDs
 *   GET  /ops/agents/<container>/logs?tail=N
 *   POST /ops/agents/<container>/restart
 *   POST /ops/agents/<container>/stop
 */

export interface AgentStats {
  name: string;
  state: string;
  health: string | null;
  startedAt: string | null;
  restartCount: number;
  /** Percent of one CPU (100 = one full core). Null while stopped. */
  cpuPercent: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  netRxBytes: number | null;
  netTxBytes: number | null;
  pids: number | null;
}

export interface AgentOps {
  /** Docker engine version, as a liveness check. */
  ping(): Promise<string>;
  /** Null when there is no managed container by that name. */
  stats(name: string): Promise<AgentStats | null>;
  logs(name: string, tail: number): Promise<string | null>;
  restart(name: string): Promise<boolean>;
  stop(name: string): Promise<boolean>;
}

interface RawStats {
  cpu_stats?: { cpu_usage?: { total_usage?: number; percpu_usage?: number[] }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number };
  memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> };
  networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }>;
  pids_stats?: { current?: number };
}

/** `docker stats` arithmetic: CPU as a share of one core, memory without the page cache. */
export function summarizeStats(raw: RawStats): Pick<AgentStats, "cpuPercent" | "memoryBytes" | "memoryLimitBytes" | "netRxBytes" | "netTxBytes" | "pids"> {
  const cpu = raw.cpu_stats;
  const pre = raw.precpu_stats;
  const cpuDelta = (cpu?.cpu_usage?.total_usage ?? 0) - (pre?.cpu_usage?.total_usage ?? 0);
  const sysDelta = (cpu?.system_cpu_usage ?? 0) - (pre?.system_cpu_usage ?? 0);
  const online = cpu?.online_cpus || cpu?.cpu_usage?.percpu_usage?.length || 1;
  const cpuPercent = cpuDelta > 0 && sysDelta > 0 ? Math.round((cpuDelta / sysDelta) * online * 1000) / 10 : 0;
  const mem = raw.memory_stats;
  const cache = mem?.stats?.inactive_file ?? mem?.stats?.total_inactive_file ?? mem?.stats?.cache ?? 0;
  const nets = Object.values(raw.networks ?? {});
  return {
    cpuPercent,
    memoryBytes: mem?.usage === undefined ? null : Math.max(0, mem.usage - cache),
    memoryLimitBytes: mem?.limit ?? null,
    netRxBytes: nets.length ? nets.reduce((n, x) => n + (x.rx_bytes ?? 0), 0) : null,
    netTxBytes: nets.length ? nets.reduce((n, x) => n + (x.tx_bytes ?? 0), 0) : null,
    pids: raw.pids_stats?.current ?? null,
  };
}

function statusOf(err: unknown): number | undefined {
  return typeof err === "object" && err !== null ? (err as { statusCode?: number }).statusCode : undefined;
}

/** The real thing, on the provisioner's Docker socket. */
export class DockerAgentOps implements AgentOps {
  constructor(private readonly docker: Docker = new Docker()) {}

  async ping(): Promise<string> {
    return (await this.docker.version()).Version;
  }

  private async managed(name: string) {
    const c = this.docker.getContainer(name);
    try {
      const info = await c.inspect();
      return info.Config.Labels?.[LABEL.managed] === "true" ? { c, info } : null;
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw err;
    }
  }

  async stats(name: string): Promise<AgentStats | null> {
    const found = await this.managed(name);
    if (!found) return null;
    const { c, info } = found;
    const running = info.State.Status === "running";
    const usage = running
      ? summarizeStats((await c.stats({ stream: false })) as RawStats)
      : { cpuPercent: null, memoryBytes: null, memoryLimitBytes: info.HostConfig.Memory || null, netRxBytes: null, netTxBytes: null, pids: null };
    return {
      name,
      state: info.State.Status,
      health: info.State.Health?.Status ?? null,
      startedAt: running ? info.State.StartedAt : null,
      restartCount: info.RestartCount ?? 0,
      ...usage,
    };
  }

  async logs(name: string, tail: number): Promise<string | null> {
    const found = await this.managed(name);
    if (!found) return null;
    const buf = (await found.c.logs({ stdout: true, stderr: true, tail, timestamps: true, follow: false })) as unknown as Buffer;
    return demux(buf);
  }

  async restart(name: string): Promise<boolean> {
    const found = await this.managed(name);
    if (!found) return false;
    await found.c.restart({ t: 10 });
    return true;
  }

  async stop(name: string): Promise<boolean> {
    const found = await this.managed(name);
    if (!found) return false;
    try {
      await found.c.stop({ t: 10 });
    } catch (err) {
      if (statusOf(err) !== 304) throw err; // 304: already stopped
    }
    return true;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const ROUTE = /^\/ops\/agents\/([^/]+)(?:\/(logs|restart|stop))?$/;

type Reply = [status: number, body: unknown];

const NOT_FOUND: Reply = [404, { error: "not_found" }];

/** One managed agent's route: its stats, a logs tail, restart or stop. */
async function agentRoute(
  ops: AgentOps,
  req: { name: string; action: string | undefined; method: string | undefined; url: URL },
  log: Logger,
): Promise<Reply> {
  const { name, action, method, url } = req;
  if (!action && method === "GET") {
    const stats = await ops.stats(name);
    return stats ? [200, stats] : NOT_FOUND;
  }
  if (action === "logs" && method === "GET") {
    const tail = Math.min(2000, Math.max(1, Number(url.searchParams.get("tail") ?? "200") || 200));
    const text = await ops.logs(name, tail);
    return text === null ? NOT_FOUND : [200, { name, tail, text }];
  }
  if ((action === "restart" || action === "stop") && method === "POST") {
    const ok = await (action === "restart" ? ops.restart(name) : ops.stop(name));
    if (ok) log.info({ container: name, action }, "ops: agent action");
    return ok ? [200, { ok: true }] : NOT_FOUND;
  }
  return [405, { error: "method_not_allowed" }];
}

/** Handle one request (exported for tests). */
export async function handleOps(ops: AgentOps, req: IncomingMessage, res: ServerResponse, log: Logger): Promise<void> {
  if (!isOpsAuthorized(req.headers.authorization)) return send(res, 401, { error: "unauthorized" });
  const url = new URL(req.url ?? "/", "http://ops.internal");
  try {
    if (url.pathname === "/ops/health" && req.method === "GET") return send(res, 200, { ok: true, docker: await ops.ping() });
    const m = ROUTE.exec(url.pathname);
    const name = m?.[1] ? decodeURIComponent(m[1]) : "";
    if (!m || !AGENT_CONTAINER_NAME.test(name)) return send(res, 404, { error: "not_found" });
    const [status, body] = await agentRoute(ops, { name, action: m[2], method: req.method, url }, log);
    return send(res, status, body);
  } catch (err) {
    log.error({ err, path: url.pathname }, "ops: request failed");
    return send(res, 502, { error: "docker_error", message: err instanceof Error ? err.message.slice(0, 300) : "Docker error" });
  }
}

export function startOpsApi(ops: AgentOps, port: number, log: Logger): Server {
  const server = createServer((req, res) => {
    req.resume();
    void handleOps(ops, req, res, log);
  });
  server.listen(port, "0.0.0.0", () => log.info({ port }, "ops API listening (internal networks only)"));
  return server;
}
