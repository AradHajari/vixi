import { expect, it } from "vite-plus/test";

import { runStarvation } from "./latency.ts";
import { QUICK, runMatrix } from "./longitudinal-3yr.ts";

it("keeps a smaller, truer memory than the baselines after 120 simulated days", async () => {
  // Runs every policy twice and throws when any number differs.
  const { aggregate, deterministicHash, repeatedSeed } = await runMatrix({
    ...QUICK,
    verify: true,
  });
  expect(repeatedSeed).toBe(1);
  expect(deterministicHash).toMatch(/^[0-9a-f]{64}$/);

  const [full] = aggregate.full;
  const [addOnly] = aggregate["add-only"];
  const [decayOnly] = aggregate["decay-only"];
  expect(full!.activeCount.mean).toBeLessThan(addOnly!.activeCount.mean);
  expect(full!.activeCount.mean).toBeLessThan(decayOnly!.activeCount.mean);
  expect(full!.staleIntrusionRate.mean).toBeLessThan(addOnly!.staleIntrusionRate.mean);
  expect(full!.staleIntrusionRate.mean).toBeLessThan(decayOnly!.staleIntrusionRate.mean);
  expect(full!.opCount.mean).toBeLessThan(decayOnly!.opCount.mean);
  expect(full!.identityRetention.mean).toBe(1);
});

it("finds every live match behind 45 better-ranked dead rows, where v1 found none", () => {
  expect(runStarvation().found).toEqual({ v1PostFilter: 0, v2PreFilter: 5 });
});
