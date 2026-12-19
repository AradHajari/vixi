import * as MemoryService from "@vixi/memory/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

/** One memory store per server, beside its other state, so dev and test servers stay isolated. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return MemoryService.layer({ dbPath: path.join(config.stateDir, "memory", "memory.db") });
  }),
);

export const layerTest = MemoryService.layer({ dbPath: ":memory:" });
