/** Validate the environment once at server start, so a misconfiguration fails loudly at boot. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { webEnv } = await import("./lib/env");
  const env = webEnv();
  if (env.TELEGRAM_MANAGER_BOT_TOKEN) {
    // Point the Telegram manager bot at this server; retried in the background until Telegram answers.
    const { registerWebhook } = await import("./lib/telegram-pairing");
    const { logger } = await import("./lib/logger");
    const attempt = (delayMs: number): void => {
      registerWebhook(env.VIXI_BASE_URL).then(
        () => logger.info("telegram: manager bot webhook registered"),
        (err: unknown) => {
          logger.warn({ err }, "telegram: webhook registration failed, retrying");
          setTimeout(() => attempt(Math.min(delayMs * 2, 300_000)), delayMs).unref();
        },
      );
    };
    attempt(5_000);
  }
}
