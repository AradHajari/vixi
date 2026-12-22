import { MemoryError, type MemoryRequest, type MemoryState } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * The person's own memory, the same file their agents read through `vixi-memory`'s MCP server.
 * It belongs to the person, not to this server, so it lives in their home folder.
 */
export class MemoryService extends Context.Service<
  MemoryService,
  {
    readonly request: (input: MemoryRequest) => Effect.Effect<MemoryState, MemoryError>;
  }
>()("t3/memory/MemoryService") {}

const toMemoryError = (cause: unknown) =>
  new MemoryError({ message: cause instanceof Error ? cause.message : String(cause) });

const make = Effect.gen(function* () {
  // Opened on first use: most sessions never look at the memory.
  const open = yield* Effect.cached(
    Effect.tryPromise({
      try: async () => {
        const { handle, openMemory } = await import("vixi-memory");
        return { handle, memory: openMemory() };
      },
      catch: toMemoryError,
    }),
  );
  return MemoryService.of({
    request: Effect.fn("MemoryService.request")(function* (input) {
      const { handle, memory } = yield* open;
      return yield* Effect.tryPromise({
        try: () => handle(memory, input),
        catch: toMemoryError,
      });
    }),
  });
});

export const layer = Layer.effect(MemoryService, make);
