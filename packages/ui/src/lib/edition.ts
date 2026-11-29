// Which edition the connected server is. Set once, when /v1/config arrives (changing server restarts the app).
// Old servers do not say: they are all Vixi Cloud, and so is a server that has not answered yet.
import type { ClientConfig } from "@hermes/client";

let current: ClientConfig["edition"] = "cloud";
export function setEdition(config: Pick<ClientConfig, "edition"> | null): void { current = config?.edition === "self-hosted" ? "self-hosted" : "cloud"; }
/** Plans, billing and upgrade prompts exist only on Vixi Cloud. */
export const isSelfHosted = (): boolean => current === "self-hosted";
