import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

/** The map keeps its own state, so this is one plain request and no query cache. */
export const createMemoryRequestCommand = <R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) =>
  createEnvironmentRpcCommand(runtime, {
    label: "environment-data:memory:request",
    tag: WS_METHODS.memoryRequest,
  });
