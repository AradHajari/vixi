import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createNightbookEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    page: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:nightbook:page",
      tag: WS_METHODS.nightbookPage,
      // Asking for the page is what starts Nightbook, so each opening asks again.
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    /** The window keeps its own state, so this is one plain request and no query cache. */
    request: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:nightbook:request",
      tag: WS_METHODS.nightbookRequest,
    }),
    card: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:nightbook:card",
      tag: WS_METHODS.nightbookCard,
    }),
    bringOldNotes: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:nightbook:bring-old-notes",
      tag: WS_METHODS.nightbookBringOldNotes,
    }),
  };
}
