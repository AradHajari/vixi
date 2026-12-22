import { createMemoryRequestCommand } from "@t3tools/client-runtime/state/memory";
import { AuthSettingsWriteScope } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const memoryRequest = createMemoryRequestCommand(connectionAtomRuntime);

/** Connected computers whose memory this client may open, this computer first. */
export function useMemoryEnvironments() {
  const { environments } = useEnvironments();
  const allowed = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  return environments
    .filter(
      ({ connection, environmentId, serverConfig }) =>
        connection.phase === "connected" &&
        serverConfig?.environment.capabilities.memory === true &&
        allowed.has(environmentId),
    )
    .toSorted(
      (a, b) =>
        Number(b.entry.target._tag === "PrimaryConnectionTarget") -
        Number(a.entry.target._tag === "PrimaryConnectionTarget"),
    );
}
