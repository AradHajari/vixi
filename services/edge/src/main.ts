import { MemoryBus, RedisBus } from "./bus.ts";
import { loadConfig } from "./config.ts";
import { makeControl } from "./control.ts";
import { RedisPresenceStore } from "./presence.ts";
import { createEdge, jsonLogger } from "./server.ts";

const config = loadConfig();
const bus = config.redisUrl ? new RedisBus(config.redisUrl) : new MemoryBus();
if (!config.redisUrl) jsonLogger("warn", "no_redis_url", { note: "events and revocations will not be received" });
const edge = createEdge({ config, control: makeControl(config.controlUrl, config.edgeSharedSecret, config.controlTimeoutMs), bus, presenceStore: bus instanceof RedisBus ? new RedisPresenceStore(bus.cmd) : null });
void edge.listen().then((port) => jsonLogger("info", "edge_listening", { port, cors: config.corsOrigins, wakeHoldMs: config.wakeHoldMs }));

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    jsonLogger("info", "edge_stopping", { sig });
    // In-flight requests get config.drainMs to finish (swarm's stop grace period is 10 s, then SIGKILL).
    const force = setTimeout(() => process.exit(0), config.drainMs + 1_500);
    force.unref();
    edge.close(config.drainMs).finally(() => process.exit(0));
  });
}

// A bug in one request must not take every tenant's tunnel down with it.
process.on("uncaughtException", (e) => jsonLogger("error", "uncaught_exception", { err: String(e), stack: (e as Error)?.stack }));
process.on("unhandledRejection", (e) => jsonLogger("error", "unhandled_rejection", { err: String(e) }));
