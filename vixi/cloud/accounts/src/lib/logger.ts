import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  base: { service: process.env.VIXI_SERVICE ?? "accounts" },
  redact: {
    paths: [
      "*.password",
      "*.token",
      "*.apiKey",
      "*.key",
      "*.secret",
      "headers.authorization",
      "headers.cookie",
      "*.modelKey",
      "*.instanceToken",
    ],
    censor: "[redacted]",
  },
});
