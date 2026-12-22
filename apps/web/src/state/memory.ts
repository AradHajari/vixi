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

const captures = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:memory:captures",
  tag: WS_METHODS.subscribeMemoryCaptures,
  idleTtlMs: 30_000,
});

/**
 * The shared Memory UI fetches imperatively through its `MemoryClient`, so reads are commands
 * too (as `threadTitlesRead` is); the revision subscription tells it when to refetch.
 */
export const memoryEnvironment = {
  revision,
  captures,
  syncStatus: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:memory:sync-status",
    tag: WS_METHODS.memorySyncStatus,
    staleTimeMs: 0,
    refreshTrigger: ({ environmentId }) => revision({ environmentId, input: {} }),
  }),
  /** The new-thread Memory card's counts and hottest memories, refetched on every revision. */
  overview: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:memory:overview",
    tag: WS_METHODS.memoryList,
    staleTimeMs: 0,
    idleTtlMs: 30_000,
    refreshTrigger: ({ environmentId }) => revision({ environmentId, input: {} }),
  }),
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:list",
    tag: WS_METHODS.memoryList,
  }),
  get: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:get",
    tag: WS_METHODS.memoryGet,
  }),
  graph: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:graph",
    tag: WS_METHODS.memoryGraph,
  }),
  explain: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:explain",
    tag: WS_METHODS.memoryExplain,
  }),
  primer: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:primer",
    tag: WS_METHODS.memoryPrimer,
  }),
  activity: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:activity",
    tag: WS_METHODS.memoryActivity,
  }),
  readSyncStatus: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:read-sync-status",
    tag: WS_METHODS.memorySyncStatus,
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
  placeEntities: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:place-entities",
    tag: WS_METHODS.memoryPlaceEntities,
  }),
  connect: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:connect",
    tag: WS_METHODS.memoryConnect,
  }),
  syncNow: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:sync-now",
    tag: WS_METHODS.memorySyncNow,
  }),
  undoCapture: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:undo-capture",
    tag: WS_METHODS.memoryUndoCapture,
  }),
  checkup: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:checkup",
    tag: WS_METHODS.memoryCheckup,
  }),
  resolveCheckup: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:resolve-checkup",
    tag: WS_METHODS.memoryResolveCheckup,
  }),
  bootstrap: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:bootstrap",
    tag: WS_METHODS.memoryBootstrap,
  }),
  saveLocalLayout: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:save-local-layout",
    tag: WS_METHODS.memorySaveLocalLayout,
  }),
  resetLocalLayout: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:memory:reset-local-layout",
    tag: WS_METHODS.memoryResetLocalLayout,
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
