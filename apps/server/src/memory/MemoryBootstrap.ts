import type { MemoryBootstrapInput, MemoryBootstrapResult } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as MemoryService from "@vixi/memory/effect";
import { previewHistory, resolveSources } from "@vixi/memory/history";
import { openNodeSqlite } from "@vixi/memory/node-sqlite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

export class MemoryBootstrap extends Context.Service<
  MemoryBootstrap,
  {
    /**
     * Finds lasting statements in the user's past agent chats. With `apply` they wait in Checkup;
     * nothing becomes memory until the user keeps it.
     */
    readonly scan: (
      input: MemoryBootstrapInput,
    ) => Effect.Effect<MemoryBootstrapResult, MemoryService.MemoryServiceError>;
  }
>()("t3/memory/MemoryBootstrap") {}

const toError = (cause: unknown) =>
  new MemoryService.MemoryServiceError({
    reason: "failed",
    detail: cause instanceof Error ? cause.message : String(cause),
  });

const make = Effect.fn("MemoryBootstrap.make")(function* (dbPath: string) {
  const memory = yield* MemoryService.MemoryService;
  const home = yield* HostProcess.HomeDirectory;
  // One scan at a time: they read a lot, and an apply must see what the previous one queued.
  const scanning = yield* Semaphore.make(1);

  const scan = Effect.fn("MemoryBootstrap.scan")(
    function* (input: MemoryBootstrapInput) {
      const sources = resolveSources(input.sources);
      if (sources === null) {
        return yield* new MemoryService.MemoryServiceError({
          reason: "invalid",
          detail: "Unknown chat history source.",
        });
      }
      // Its own connection, only to leave out what is already remembered or was offered before.
      const db = yield* Effect.acquireRelease(
        Effect.try({ try: () => openNodeSqlite(dbPath), catch: toError }),
        (opened) => Effect.sync(() => opened.close()),
      );
      const found = yield* Effect.tryPromise({
        try: () => previewHistory({ home, sources, db }),
        catch: toError,
      });
      if (input.apply !== true) return found;
      return { ...found, applied: true, added: yield* memory.addToInbox(found.candidates) };
    },
    Effect.scoped,
    scanning.withPermits(1),
  );

  return MemoryBootstrap.of({ scan });
});

export const layer = (dbPath: string) => Layer.effect(MemoryBootstrap, make(dbPath));
