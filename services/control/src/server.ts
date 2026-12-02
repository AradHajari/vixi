// Entry point: load env, build the app, listen, shut down gracefully.
import { buildApp } from "./app";
import { loadEnv } from "./env";

const env = loadEnv();
const { app, close } = await buildApp({ env });
await app.listen({ port: env.PORT, host: env.HOST });
// A background promise someone forgot to catch is logged, not a restart that drops every open request (as in edge).
process.on("unhandledRejection", (err) => app.log.error({ err: String(err), stack: (err as Error)?.stack }, "unhandled rejection"));

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    // Rolling update: the proxy can still send this task a request for a moment after SIGTERM (Docker's grace is 10 s).
    const drain = Math.max(0, Math.min(8000, Number(process.env.SHUTDOWN_DRAIN_MS ?? 3000) || 0));
    app.log.info({ sig, drain }, "shutting down");
    setTimeout(() => close().then(() => process.exit(0), () => process.exit(1)), drain);
  });
}
