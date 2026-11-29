// Strips secrets from text before it is stored in a log or sent in a problem report. The rules live in @hermes/protocol
// (packages/protocol/src/redact.ts), shared with the web/desktop/Capacitor and admin crash screens.
export { redactSecrets as redact, safeClip } from "@hermes/protocol";
