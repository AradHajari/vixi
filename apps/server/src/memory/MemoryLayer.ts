import * as HostProcess from "@t3tools/shared/HostProcess";
import { memoryPathsFor, resolveMemoryPaths, type MemoryPaths } from "@vixi/memory/paths";
import * as MemoryService from "@vixi/memory/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import * as MemoryBootstrap from "./MemoryBootstrap.ts";

/**
 * The personal store (`~/.memory`) is shared with the CLI and every agent's MCP server, so only
 * a production server opens it. Dev servers, tests and servers on another base dir keep their
 * own store beside their state. Only a personal store syncs and downloads the embedding model.
 */
export const resolveServerMemoryStore = (input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly defaultBaseDir: string;
  readonly stateDir: string;
  readonly devUrl: URL | undefined;
  readonly join: (...segments: ReadonlyArray<string>) => string;
}): { readonly paths: MemoryPaths; readonly personal: boolean } => {
  const test = input.env.VITEST !== undefined || input.env.NODE_ENV === "test";
  if (input.env.MEMORY_DIR?.trim() || input.env.VIXI_MEMORY_DIR?.trim()) {
    return { paths: resolveMemoryPaths(input.env, input.home), personal: !test };
  }
  const production =
    input.devUrl === undefined && input.stateDir === input.join(input.defaultBaseDir, "userdata");
  if (!test && production) {
    return { paths: resolveMemoryPaths(input.env, input.home), personal: true };
  }
  return { paths: memoryPathsFor(input.join(input.stateDir, "memory")), personal: false };
};

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const env = yield* HostProcess.Environment;
    const { paths, personal } = resolveServerMemoryStore({
      env,
      home: yield* HostProcess.HomeDirectory,
      defaultBaseDir: yield* resolveBaseDir(undefined),
      stateDir: config.stateDir,
      devUrl: config.devUrl,
      join: path.join,
    });
    return MemoryBootstrap.layer(paths.db).pipe(
      Layer.provideMerge(
        MemoryService.layer({
          paths,
          sync: personal,
          embeddings: personal || env.MEMORY_EMBED === "1",
        }),
      ),
    );
  }),
);

export const layerTest = MemoryService.layer({
  paths: memoryPathsFor("/nonexistent-memory"),
  dbPath: ":memory:",
});
