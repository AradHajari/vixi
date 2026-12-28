import { createNightbookEnvironmentAtoms } from "@t3tools/client-runtime/state/nightbook";
import { AuthSettingsWriteScope } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const nightbookEnvironment = createNightbookEnvironmentAtoms(connectionAtomRuntime);

/** Connected computers whose memory this client may open, this computer first. */
export function useNightbookEnvironments() {
  const { environments } = useEnvironments();
  const allowed = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  return environments
    .filter(
      ({ connection, environmentId, serverConfig }) =>
        connection.phase === "connected" &&
        serverConfig?.environment.capabilities.nightbook === true &&
        allowed.has(environmentId),
    )
    .toSorted(
      (a, b) =>
        Number(b.entry.target._tag === "PrimaryConnectionTarget") -
        Number(a.entry.target._tag === "PrimaryConnectionTarget"),
    );
}
