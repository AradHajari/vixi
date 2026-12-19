// `vixi-computer serve`: one daemon per user, reachable only over a 0600 Unix socket (or a named pipe on Windows).
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { defaultSocketPath } from "./client.ts";
import { ConsentStore } from "./consent.ts";
import { ensureMacDaemon, resolveDriverCommand } from "./driver/fetch.ts";
import { McpStdioDriver, type Driver } from "./driver/mcpStdio.ts";
import { ComputerEngine } from "./engine.ts";
import { NativeMacOverlay, noopOverlay } from "./overlay.ts";
import { computerHome } from "./paths.ts";
import type { DaemonEvent, DaemonRequest, DaemonResponse } from "./protocol.ts";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Take the single-instance lock, replacing a stale one. Returns a release function, or undefined when another daemon runs. */
export function acquireLock(home = computerHome()): (() => void) | undefined {
  NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
  NodeFS.chmodSync(home, 0o700);
  const lockPath = NodePath.join(home, "daemon.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      NodeFS.writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
      return () => NodeFS.rmSync(lockPath, { force: true });
    } catch {
      const holder = Number(NodeFS.readFileSync(lockPath, "utf8").trim());
      if (Number.isInteger(holder) && holder > 0 && pidAlive(holder)) return undefined;
      NodeFS.rmSync(lockPath, { force: true });
    }
  }
  return undefined;
}

/** A driver started on first use and restarted when its process went away. */
export function lazyDriver(): () => Promise<Driver> {
  let current: Promise<McpStdioDriver> | undefined;
  return async () => {
    if (current) {
      const driver = await current.catch(() => undefined);
      if (driver?.alive) return driver;
    }
    const cmd = resolveDriverCommand();
    if (!cmd)
      throw new Error(
        "Vixi Computer Use driver is not installed: run `vixi-computer fetch-driver`",
      );
    current = ensureMacDaemon(cmd).then(() =>
      McpStdioDriver.start({ command: cmd.command, env: cmd.env }),
    );
    return current;
  };
}

export async function serve(socketPath = defaultSocketPath()): Promise<NodeNet.Server | undefined> {
  const home = computerHome();
  const release = acquireLock(home);
  if (!release) {
    process.stderr.write("vixi-computer: a daemon is already running\n");
    return undefined;
  }
  const connections = new Set<NodeNet.Socket>();
  const send = (socket: NodeNet.Socket, message: DaemonResponse | DaemonEvent) => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };
  const consent = new ConsentStore({
    device: NodeOS.hostname(),
    home,
    emit: (request) => {
      for (const socket of connections) send(socket, { event: "consent", request });
    },
  });
  const overlay = process.platform === "darwin" ? new NativeMacOverlay() : noopOverlay();
  const engine = new ComputerEngine({ driver: lazyDriver(), consent, overlay });

  const handle = async (
    socket: NodeNet.Socket,
    streams: Set<string>,
    request: DaemonRequest,
  ): Promise<unknown> => {
    switch (request.method) {
      case "health":
        return engine.health();
      case "tool.call":
        return engine.call(request.params.name, request.params.args, request.params.caller);
      case "consent.list":
        return consent.list();
      case "consent.respond":
        return { ok: consent.respond(request.params.requestId, request.params.scope) };
      case "stop":
        return engine.stop(request.params.threadId);
      case "stream.subscribe": {
        const streamId: string = engine.stream.subscribe(
          request.params.windowId,
          {
            frame: (frame) => send(socket, { event: "frame", frame }),
            ended: () => {
              streams.delete(streamId);
              send(socket, { event: "stream.ended", streamId });
            },
          },
          request.params.maxFps,
        );
        streams.add(streamId);
        return { streamId };
      }
      case "stream.unsubscribe":
        streams.delete(request.params.streamId);
        engine.stream.unsubscribe(request.params.streamId);
        return { ok: true };
      case "stream.ack":
        engine.stream.ack(request.params.streamId, request.params.seq);
        return { ok: true };
      case "audit.tail":
        return consent.tailAudit(request.params.limit);
      case "grants.list":
        return consent.listAlways();
    }
  };

  const server = NodeNet.createServer((socket) => {
    connections.add(socket);
    const streams = new Set<string>();
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let request: DaemonRequest;
        try {
          request = JSON.parse(line) as DaemonRequest;
        } catch {
          continue;
        }
        handle(socket, streams, request).then(
          (result) => send(socket, { id: request.id, ok: true, result }),
          (error: unknown) =>
            send(socket, {
              id: request.id,
              ok: false,
              error: {
                code: "internal",
                message: error instanceof Error ? error.message : String(error),
              },
            }),
        );
      }
    });
    socket.on("close", () => {
      connections.delete(socket);
      for (const id of streams) engine.stream.unsubscribe(id);
    });
    socket.on("error", () => socket.destroy());
  });

  if (process.platform !== "win32") NodeFS.rmSync(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  if (process.platform !== "win32") NodeFS.chmodSync(socketPath, 0o600);

  const shutdown = () => {
    engine.stream.stopAll();
    void engine.stop();
    overlay.close();
    server.close();
    if (process.platform !== "win32") NodeFS.rmSync(socketPath, { force: true });
    release();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}
