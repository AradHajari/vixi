// Entry point: load env, build the app, listen, shut down gracefully.
import { buildApp } from "./app";
import { loadEnv } from "./env";

const env = loadEnv();
const { app, close } = await buildApp({ env });
await app.listen({ port: env.PORT, host: env.HOST });

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    // Rolling update (start-first): the new task is healthy before this one gets SIGTERM, but the proxy can still send
    // this one a request for a moment. Keep serving for SHUTDOWN_DRAIN_MS, then close (Docker's stop grace is 10 s).
    // Seen on prod 2026-11-18: one 503 during a control rollout.
    const drain = Math.max(0, Math.min(8000, Number(process.env.SHUTDOWN_DRAIN_MS ?? 3000) || 0));
    app.log.info({ sig, drain }, "shutting down");
    setTimeout(() => close().then(() => process.exit(0), () => process.exit(1)), drain);
  });
}
