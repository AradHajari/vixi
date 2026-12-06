/** Validate the environment once at server start, so a misconfiguration fails loudly at boot. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { webEnv } = await import("./lib/env");
  webEnv();
}
