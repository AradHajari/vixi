// Saved credentials (Settings > Saved credentials). Mirrors the web list (packages/ui settings.tsx): deleting a
// credential that backs a connection card also disconnects that service (the server does it; control routes/vault.ts).
import { CONNECTIONS } from "@hermes/protocol";
import { agoPhrase } from "./format";

/** Control reports services by connection id ("telegram"); show the display name when we know it. */
export const serviceLabel = (service: string): string => CONNECTIONS.find((c) => c.id === service)?.name ?? service;

/** Saved logins and custom APIs keep one item per entry; any other service id is a connection card. */
export const disconnectsCard = (service: string): boolean =>
  service !== "site_logins" && service !== "custom_api" && CONNECTIONS.some((c) => c.id === service);

export const vaultMeta = (createdAt: string, lastUsedAt: string | null): string =>
  `${agoPhrase(createdAt, Date.now(), "Saved")} · ${lastUsedAt ? agoPhrase(lastUsedAt, Date.now(), "used") : "never used"}`;
