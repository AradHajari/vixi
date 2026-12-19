import type { EnvironmentId } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

const revision = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:memory:revision",
  tag: WS_METHODS.subscribeMemoryRevision,
  idleTtlMs: 30_000,
});

// Agents write memories mid-turn, so every open view refetches when the store's revision moves.
const refreshOnRevision = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
  revision({ environmentId, input: {} });

export const memoryEnvironment = {
  list: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:memory:list",
    tag: WS_METHODS.memoryList,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  get: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:memory:get",
    tag: WS_METHODS.memoryGet,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  primer: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:memory:primer",
    tag: WS_METHODS.memoryPrimer,
    staleTimeMs: 0,
    refreshTrigger: refreshOnRevision,
  }),
  remember: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:remember",
    tag: WS_METHODS.memoryRemember,
  }),
  correct: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:correct",
    tag: WS_METHODS.memoryCorrect,
  }),
  action: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:action",
    tag: WS_METHODS.memoryAction,
  }),
};

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-memory-supported:none"));

const memorySupportedAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.memory ===
      true,
  ).pipe(Atom.withLabel(`web-memory-supported:${environmentId}`)),
);

export function useMemorySupported(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null ? FALSE_ATOM : memorySupportedAtomFamily(environmentId),
  );
}
