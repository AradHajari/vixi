import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createVixiMemoryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    page: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vixi-memory:page",
      tag: WS_METHODS.vixiMemoryPage,
      // Asking for the page is what starts Vixi Memory, so each opening asks again.
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    /** The window keeps its own state, so this is one plain request and no query cache. */
    request: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:vixi-memory:request",
      tag: WS_METHODS.vixiMemoryRequest,
    }),
    card: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:vixi-memory:card",
      tag: WS_METHODS.vixiMemoryCard,
    }),
    bringOldNotes: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:vixi-memory:bring-old-notes",
      tag: WS_METHODS.vixiMemoryBringOldNotes,
    }),
  };
}
