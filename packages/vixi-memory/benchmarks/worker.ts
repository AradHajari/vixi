import * as NodeWorkerThreads from "node:worker_threads";

import type { Policy } from "./policies.ts";
import { simulate, type RunResult } from "./simulate.ts";
import { buildWorld, type World } from "./world.ts";

export interface Job {
  readonly policy: Policy;
  readonly seed: number;
  readonly days: number;
  readonly checkpoints?: ReadonlyArray<number> | undefined;
  readonly everyNthQuery?: number | undefined;
}

export interface JobResult {
  readonly run: RunResult;
  readonly totals: World["totals"];
}

const { parentPort } = NodeWorkerThreads;

parentPort?.on("message", (job: Job) => {
  const world = buildWorld(job.seed, job.days);
  const run = simulate(job.policy, world, {
    checkpoints: job.checkpoints,
    everyNthQuery: job.everyNthQuery,
  });
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A Node worker, not a window.
  parentPort!.postMessage({ run, totals: world.totals } satisfies JobResult);
});
