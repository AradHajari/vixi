import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { openNodeSqlite } from "@vixi/memory/node-sqlite";
import { memoryPathsFor } from "@vixi/memory/paths";
import { MemoryStore } from "@vixi/memory";
import * as MemoryService from "@vixi/memory/effect";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { resolveServerMemoryStore } from "./MemoryLayer.ts";

const home = "/home/ada";
const base = {
  home,
  defaultBaseDir: "/home/ada/.vixi",
  stateDir: "/home/ada/.vixi/userdata",
  devUrl: undefined,
  join: (...segments: ReadonlyArray<string>) => segments.join("/"),
};

describe("resolveServerMemoryStore", () => {
  it.each([
    ["a production server", {}, base, "/home/ada/.memory", true],
    [
      "an explicit memory dir",
      { MEMORY_DIR: "~/notes/mem" },
      { ...base, stateDir: "/tmp/t3/dev" },
      "/home/ada/notes/mem",
      true,
    ],
    [
      "a dev server",
      {},
      { ...base, stateDir: "/home/ada/.vixi/dev", devUrl: new URL("http://127.0.0.1:5733") },
      "/home/ada/.vixi/dev/memory",
      false,
    ],
    [
      "another base dir",
      {},
      { ...base, stateDir: "/work/tree/.t3/userdata" },
      "/work/tree/.t3/userdata/memory",
      false,
    ],
    ["a test", { VITEST: "true" }, base, "/home/ada/.vixi/userdata/memory", false],
    [
      "a test with an explicit memory dir",
      { VITEST: "true", MEMORY_DIR: "/tmp/mem" },
      base,
      "/tmp/mem",
      false,
    ],
  ])("%s", (_name, env, input, dir, personal) => {
    const resolved = resolveServerMemoryStore({ ...input, env });
    expect(resolved.paths.dir).toBe(dir);
    expect(resolved.paths.db).toBe(`${dir}/memory.db`);
    expect(resolved.personal).toBe(personal);
  });
});

describe("MemoryService on a shared file", () => {
  it.effect("bumps the revision when another process commits", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = memoryPathsFor(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-memory-shared-" }),
      );
      const memory = yield* MemoryService.make({ paths });
      yield* TestClock.adjust("2 seconds");
      const idle = yield* SubscriptionRef.get(memory.revision);

      const other = MemoryStore.open({ storage: openNodeSqlite(paths.db) });
      other.remember({ statement: "Prefers tabs over spaces", origin: "user" }, {});
      other.close();
      yield* TestClock.adjust("2 seconds");
      const afterExternal = yield* SubscriptionRef.get(memory.revision);
      expect(afterExternal).toBeGreaterThan(idle);

      // Its own writes bump directly and are not counted again by the poll.
      yield* memory.remember({ statement: "Deploys from main", origin: "user" }, {});
      yield* TestClock.adjust("2 seconds");
      expect(yield* SubscriptionRef.get(memory.revision)).toBe(afterExternal + 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
