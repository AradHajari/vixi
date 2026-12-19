import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime.ts";

const revision = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "nitro:memory:revision",
  tag: WS_METHODS.subscribeMemoryRevision,
  idleTtlMs: 30_000,
});

const refreshOnRevision = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
  revision({ environmentId, input: {} });

/** apps/mobile's `state/memory.ts`: reads refetch whenever the host's memory revision moves. */
export const memoryEnvironment = {
  list: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "nitro:memory:list",
    tag: WS_METHODS.memoryList,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  detail: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "nitro:memory:detail",
    tag: WS_METHODS.memoryGet,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  action: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "nitro:memory:action",
    tag: WS_METHODS.memoryAction,
  }),
};

export function supportsMemory(serverConfig: {
  readonly environment: { readonly capabilities: { readonly memory?: boolean } };
}): boolean {
  return serverConfig.environment.capabilities.memory === true;
}
