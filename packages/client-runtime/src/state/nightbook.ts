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
    }),
    /** The window keeps its own state, so this is one plain request and no query cache. */
    request: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:nightbook:request",
      tag: WS_METHODS.nightbookRequest,
    }),
  };
}
