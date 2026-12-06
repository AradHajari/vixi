import Docker from "dockerode";
import type { ContainerSpec } from "./spec";
import { AGENT_DATA_DIR, LABEL } from "./spec";
import { tarFiles } from "./tar";

/**
 * The slice of the Docker Engine API the provisioner uses. The interface keeps the convergence
 * logic testable with an in-memory fake; `DockerRuntime` is the real thing (dockerode).
 */

export type ContainerState = "running" | "stopped" | "missing";

export interface ManagedContainer {
  id: string;
  name: string;
  state: Exclude<ContainerState, "missing">;
  labels: Record<string, string>;
  /** The image id the container was created from. */
  imageId?: string;
}

export interface ContainerRuntime {
  inspect(name: string): Promise<ManagedContainer | null>;
  /** The local image id a reference resolves to now, or null when it is not present. */
  imageId?(ref: string): Promise<string | null>;
  ensureVolume(name: string, labels: Record<string, string>): Promise<void>;
  removeVolume(name: string): Promise<void>;
  create(spec: ContainerSpec): Promise<void>;
  start(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  listManaged(): Promise<ManagedContainer[]>;
  /** Run a one-shot container to completion; returns exit code and combined output. */
  runOnce(opts: OneShot): Promise<{ exitCode: number; output: string }>;
  /** Run a command in a running container as `user`; returns exit code and combined output. */
  exec(name: string, cmd: string[], user?: string): Promise<{ exitCode: number; output: string }>;
}

export interface OneShot {
  image: string;
  cmd: string[];
  env: Record<string, string>;
  binds: string[];
  network?: string;
  labels?: Record<string, string>;
  /** Replaces the image's entrypoint (the agent image's is its init system). */
  entrypoint?: string[];
  user?: string;
  /** Copied into the container under `/payload` before it starts. */
  files?: { path: string; content: string }[];
}

function stateOf(s: string | undefined): "running" | "stopped" {
  return s === "running" || s === "restarting" ? "running" : "stopped";
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { statusCode?: number }).statusCode === 404;
}

function isConflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { statusCode?: number }).statusCode === 409;
}

export class DockerRuntime implements ContainerRuntime {
  constructor(private readonly docker: Docker = new Docker()) {}

  async inspect(name: string): Promise<ManagedContainer | null> {
    try {
      const info = await this.docker.getContainer(name).inspect();
      return {
        id: info.Id,
        name: info.Name.replace(/^\//, ""),
        state: stateOf(info.State.Status),
        labels: info.Config.Labels ?? {},
        imageId: info.Image,
      };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async imageId(ref: string): Promise<string | null> {
    try {
      return (await this.docker.getImage(ref).inspect()).Id;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async ensureVolume(name: string, labels: Record<string, string>): Promise<void> {
    try {
      await this.docker.getVolume(name).inspect();
    } catch (err) {
      if (!isNotFound(err)) throw err;
      await this.docker.createVolume({ Name: name, Labels: labels });
    }
  }

  async removeVolume(name: string): Promise<void> {
    try {
      await this.docker.getVolume(name).remove();
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  async create(spec: ContainerSpec): Promise<void> {
    await this.pullIfMissing(spec.image);
    const hc = spec.hostConfig;
    try {
      await this.docker.createContainer({
        name: spec.name,
        Image: spec.image,
        Cmd: spec.cmd,
        Env: Object.entries(spec.env).map(([k, v]) => `${k}=${v}`),
        Labels: { ...spec.labels, [LABEL.configHash]: spec.configHash },
        Healthcheck: {
          Test: spec.healthcheck.test,
          Interval: spec.healthcheck.intervalNs,
          Timeout: spec.healthcheck.timeoutNs,
          Retries: spec.healthcheck.retries,
          StartPeriod: spec.healthcheck.startPeriodNs,
        },
        HostConfig: {
          Memory: hc.memoryBytes,
          MemorySwap: hc.memoryBytes,
          NanoCpus: hc.nanoCpus,
          PidsLimit: hc.pidsLimit,
          ...(hc.runtime ? { Runtime: hc.runtime } : {}),
          RestartPolicy: { Name: hc.restartPolicy },
          Mounts: [{ Type: "volume", Source: spec.volumeName, Target: AGENT_DATA_DIR }],
          Binds: hc.binds,
          ExtraHosts: hc.extraHosts,
          CapDrop: hc.capDrop,
          SecurityOpt: hc.securityOpt,
          LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
          // No published ports: the edge reaches the agent over the agents network only.
          PortBindings: {},
        },
        NetworkingConfig: { EndpointsConfig: { [spec.network]: {} } },
      });
    } catch (err) {
      if (!isConflict(err)) throw err;
      // Created concurrently (a retried job); the caller re-inspects.
    }
  }

  async start(name: string): Promise<void> {
    try {
      await this.docker.getContainer(name).start();
    } catch (err) {
      // 304: already running.
      if ((err as { statusCode?: number }).statusCode !== 304) throw err;
    }
  }

  async remove(name: string): Promise<void> {
    try {
      await this.docker.getContainer(name).remove({ force: true, v: false });
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  async listManaged(): Promise<ManagedContainer[]> {
    const list = await this.docker.listContainers({ all: true, filters: { label: [`${LABEL.managed}=true`] } });
    return list.map((c) => ({
      id: c.Id,
      name: (c.Names[0] ?? "").replace(/^\//, ""),
      state: stateOf(c.State),
      labels: c.Labels ?? {},
    }));
  }

  async runOnce(opts: OneShot): Promise<{ exitCode: number; output: string }> {
    await this.pullIfMissing(opts.image);
    const container = await this.docker.createContainer({
      Image: opts.image,
      Cmd: opts.cmd,
      ...(opts.entrypoint ? { Entrypoint: opts.entrypoint } : {}),
      ...(opts.user ? { User: opts.user } : {}),
      Env: Object.entries(opts.env).map(([k, v]) => `${k}=${v}`),
      Labels: opts.labels ?? {},
      HostConfig: { Binds: opts.binds, AutoRemove: false, ...(opts.network ? { NetworkMode: opts.network } : {}) },
    });
    try {
      if (opts.files) {
        const tar = tarFiles(opts.files.map((f) => ({ path: `payload/${f.path}`, content: f.content })), ["payload"]);
        await container.putArchive(tar, { path: "/" });
      }
      await container.start();
      const result = (await container.wait()) as { StatusCode: number };
      const logs = await container.logs({ stdout: true, stderr: true, follow: false });
      return { exitCode: result.StatusCode, output: demux(logs as unknown as Buffer) };
    } finally {
      await container.remove({ force: true }).catch(() => undefined);
    }
  }

  async exec(name: string, cmd: string[], user = "hermes"): Promise<{ exitCode: number; output: string }> {
    const exec = await this.docker.getContainer(name).exec({ Cmd: cmd, User: user, AttachStdout: true, AttachStderr: true });
    const stream = await exec.start({ hijack: true, stdin: false });
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", resolve);
      stream.on("error", reject);
    });
    const info = await exec.inspect();
    return { exitCode: info.ExitCode ?? 1, output: demux(Buffer.concat(chunks)) };
  }

  /** Stream container lifecycle events for managed containers. */
  async events(onEvent: (e: { name: string; action: string }) => void): Promise<() => void> {
    const stream = (await this.docker.getEvents({
      filters: { type: ["container"], label: [`${LABEL.managed}=true`], event: ["start", "die", "stop", "destroy", "health_status"] },
    })) as NodeJS.ReadableStream & { destroy?: () => void };
    let buf = "";
    stream.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line) as { Action?: string; Actor?: { Attributes?: Record<string, string> } };
          const name = ev.Actor?.Attributes?.name;
          if (name && ev.Action) onEvent({ name, action: ev.Action });
        } catch {
          // Ignore partial or foreign lines.
        }
      }
    });
    return () => stream.destroy?.();
  }

  private async pullIfMissing(image: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    const stream = await this.docker.pull(image);
    await new Promise<void>((resolve, reject) =>
      this.docker.modem.followProgress(stream, (err: Error | null) => (err ? reject(err) : resolve())),
    );
  }
}

/** Docker multiplexes stdout/stderr with 8-byte frame headers when no TTY is attached. */
export function demux(buf: Buffer): string {
  if (!Buffer.isBuffer(buf)) return String(buf);
  const out: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + len));
    i += 8 + len;
  }
  return out.length ? Buffer.concat(out).toString("utf8") : buf.toString("utf8");
}
