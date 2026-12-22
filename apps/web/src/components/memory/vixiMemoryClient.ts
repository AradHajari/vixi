import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { MemoryClient } from "@vixi/memory/ui";
import * as Cause from "effect/Cause";
import type { AtomRegistry } from "effect/reactivity";

import { memoryEnvironment } from "../../state/memory";

type Target<I> = { readonly environmentId: EnvironmentId; readonly input: I };

/** Runs the shared Memory UI over this environment's memory RPCs. */
export function createVixiMemoryClient(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}): MemoryClient {
  const { registry, environmentId } = input;
  const scope = input.threadId === null ? {} : { threadId: input.threadId };

  // Reads stay quiet (the app shows its own error states); writes toast like every command.
  const run = async <I, A, E>(
    command: AtomCommand<Target<I>, A, E>,
    value: I,
    options: { readonly write?: boolean } = {},
  ): Promise<A> => {
    const result = await runAtomCommand(
      registry,
      command,
      { environmentId, input: value },
      { reportFailure: options.write === true, reportDefect: true },
    );
    if (result._tag === "Success") return result.value;
    const failure = Cause.squash(result.cause);
    throw failure instanceof Error ? failure : new Error(String(failure));
  };

  return {
    list: (query) => run(memoryEnvironment.list, query),
    get: (id) =>
      run(memoryEnvironment.get, { id }).catch((error: unknown) => {
        if (error instanceof Error && "reason" in error && error.reason === "not_found") {
          return null;
        }
        throw error;
      }),
    // The wire snapshot does not carry the v3 fields yet.
    graph: () =>
      run(memoryEnvironment.graph, {}).then((graph) => ({
        ...graph,
        entities: graph.entities.map((entity) => ({ createdAt: 0, ...entity })),
        memories: graph.memories.map((memory) => ({
          retractedAt: null,
          compressedInto: null,
          disputed: false,
          expiresAt: null,
          reviewAt: null,
          gen: 0,
          truth: 1,
          ...memory,
        })),
      })),
    // The wire omits `included` (a subset of `candidates`) to halve the payload.
    explain: (query) =>
      run(memoryEnvironment.explain, { ...scope, ...query }).then((result) => ({
        ...result,
        included: result.candidates.filter((candidate) => candidate.included),
      })),
    primer: () => run(memoryEnvironment.primer, scope),
    activity: (limit) => run(memoryEnvironment.activity, { limit }),
    remember: (value) => run(memoryEnvironment.remember, { ...scope, ...value }, { write: true }),
    correct: (id, statement) => run(memoryEnvironment.correct, { id, statement }, { write: true }),
    action: (id, action) =>
      run(memoryEnvironment.action, { id, action }, { write: true }).then(
        (result) => result.memory,
      ),
    moveEntity: (id, x, y) =>
      run(memoryEnvironment.placeEntities, { positions: [{ id, x, y }] }, { write: true }).then(
        () => undefined,
      ),
    placeEntities: (positions) =>
      run(memoryEnvironment.placeEntities, { positions }, { write: true }).then(() => undefined),
    connect: (value) =>
      run(memoryEnvironment.connect, value, { write: true }).then(() => undefined),
    syncStatus: () => run(memoryEnvironment.readSyncStatus, {}),
    syncNow: () => run(memoryEnvironment.syncNow, {}, { write: true }),
    subscribe: (onChange) =>
      registry.subscribe(memoryEnvironment.revision({ environmentId, input: {} }), () =>
        onChange(),
      ),
  };
}
