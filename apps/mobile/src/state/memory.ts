import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";

const revision = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "mobile-memory:revision",
  tag: WS_METHODS.subscribeMemoryRevision,
  idleTtlMs: 30_000,
});

const refreshOnRevision = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
  revision({ environmentId, input: {} });

export const memoryEnvironment = {
  list: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "mobile-memory:list",
    tag: WS_METHODS.memoryList,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  detail: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "mobile-memory:detail",
    tag: WS_METHODS.memoryGet,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  action: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "mobile-memory:action",
    tag: WS_METHODS.memoryAction,
  }),
};

export function supportsMemory(
  serverConfig: {
    readonly environment: { readonly capabilities: { readonly memory?: boolean } };
  } | null,
): boolean {
  return serverConfig?.environment.capabilities.memory === true;
}

/** Whether any connected environment serves memory, for entry points outside Settings. */
export function useMemoryAvailable(): boolean {
  return useAtomValue(environmentServerConfigsAtom, (configs) =>
    [...configs.values()].some(supportsMemory),
  );
}
