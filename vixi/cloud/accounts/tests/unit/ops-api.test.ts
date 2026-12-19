import type { AddressInfo } from "node:net";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { opsToken } from "@/lib/ops-token";
import { startOpsApi, summarizeStats, type AgentOps, type AgentStats } from "@/provisioner/ops-api";

class FakeOps implements AgentOps {
  readonly calls: string[] = [];
  readonly known = new Set(["vixi-agent-abc123defg"]);
  async ping() {
    return "29.0.0";
  }
  async stats(name: string): Promise<AgentStats | null> {
    this.calls.push(`stats:${name}`);
    return this.known.has(name)
      ? { name, state: "running", health: "healthy", startedAt: null, restartCount: 0, cpuPercent: 1, memoryBytes: 1, memoryLimitBytes: 2, netRxBytes: 0, netTxBytes: 0, pids: 3 }
      : null;
  }
  async logs(name: string, tail: number) {
    this.calls.push(`logs:${name}:${tail}`);
    return this.known.has(name) ? "line\n" : null;
  }
  async restart(name: string) {
    this.calls.push(`restart:${name}`);
    return this.known.has(name);
  }
  async stop(name: string) {
    this.calls.push(`stop:${name}`);
    return this.known.has(name);
  }
}

const ops = new FakeOps();
let base = "";
let server: ReturnType<typeof startOpsApi>;

beforeAll(async () => {
  server = startOpsApi(ops, 0, pino({ level: "silent" }));
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const call = (path: string, init: RequestInit = {}, token: string | null = opsToken()) =>
  fetch(base + path, { ...init, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("provisioner ops API", () => {
  it("refuses callers without the derived bearer", async () => {
    expect((await call("/ops/health", {}, null)).status).toBe(401);
    expect((await call("/ops/health", {}, "nope")).status).toBe(401);
    expect((await call("/ops/agents/vixi-agent-abc123defg/restart", { method: "POST" }, `${opsToken()}x`)).status).toBe(401);
    expect(ops.calls).toEqual([]);
  });

  it("acts only on agent container names, by the right method", async () => {
    expect((await call("/ops/agents/vixi-postgres-1")).status).toBe(404);
    expect((await call("/ops/agents/..%2Fetc")).status).toBe(404);
    expect((await call("/ops/agents/vixi-agent-abc123defg/restart")).status).toBe(405);
    expect(ops.calls).toEqual([]);
  });

  it("answers health, stats, logs, restart and stop", async () => {
    expect(await (await call("/ops/health")).json()).toEqual({ ok: true, docker: "29.0.0" });
    expect(await (await call("/ops/agents/vixi-agent-abc123defg")).json()).toMatchObject({ state: "running", pids: 3 });
    expect(await (await call("/ops/agents/vixi-agent-abc123defg/logs?tail=99999")).json()).toMatchObject({ tail: 2000, text: "line\n" });
    expect((await call("/ops/agents/vixi-agent-abc123defg/restart", { method: "POST" })).status).toBe(200);
    expect((await call("/ops/agents/vixi-agent-abc123defg/stop", { method: "POST" })).status).toBe(200);
    expect((await call("/ops/agents/vixi-agent-zzz999zzzz/stop", { method: "POST" })).status).toBe(404);
    expect(ops.calls).toContain("logs:vixi-agent-abc123defg:2000");
  });
});

describe("summarizeStats", () => {
  it("computes docker-stats CPU (share of a core), memory without cache and summed network", () => {
    const s = summarizeStats({
      cpu_stats: { cpu_usage: { total_usage: 2_000_000_000 }, system_cpu_usage: 20_000_000_000, online_cpus: 4 },
      precpu_stats: { cpu_usage: { total_usage: 1_000_000_000 }, system_cpu_usage: 10_000_000_000 },
      memory_stats: { usage: 300, limit: 1000, stats: { inactive_file: 100 } },
      networks: { eth0: { rx_bytes: 10, tx_bytes: 20 }, eth1: { rx_bytes: 1, tx_bytes: 2 } },
      pids_stats: { current: 42 },
    });
    expect(s).toEqual({ cpuPercent: 40, memoryBytes: 200, memoryLimitBytes: 1000, netRxBytes: 11, netTxBytes: 22, pids: 42 });
  });
});
