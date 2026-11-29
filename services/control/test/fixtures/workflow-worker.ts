// A workflow worker in its own process, for the crash test (workflows.test.ts kills it with SIGKILL mid-step).
// env: DATABASE_URL, REDIS_URL, WF_PREFIX, WF_GATEWAY, WF_BLOBS, WF_CLOCK_NOW (the test app's clock reading, ms).
// The test app runs on a fake clock that starts on a fixed date; the child follows it (ticking in real time from that reading)
// so run-age checks like the 7-day limit judge the same instants instead of failing once the real date moves on.
import { buildApp } from "../../src/app";
import { FakeDriver } from "../../src/drivers/fake";
import { loadEnv } from "../../src/env";
import { FsBlobStore } from "../../src/services/knowledge";
import { setWorkflowDeps } from "../../src/services/workflows/deps";
import { configureWorkflows, startWorkflowWorker } from "../../src/services/workflows/queue";
import { HttpGateway } from "../workflow-helpers";
import { TEST_SECRETS } from "../helpers";

const clockOffset = process.env.WF_CLOCK_NOW ? Number(process.env.WF_CLOCK_NOW) - Date.now() : 0;
const clock = { now: () => Date.now() + clockOffset };
const env = loadEnv({ DATABASE_URL: process.env.DATABASE_URL, REDIS_URL: process.env.REDIS_URL, ...TEST_SECRETS, LOG_LEVEL: "warn", INSTANCE_DRIVER: "fake", HERMES_EDGE_URL: "https://edge.test" });
const { ctx } = await buildApp({ env, driver: new FakeDriver(), clock, jobs: false, migrate: false, knowledge: { blobs: new FsBlobStore(process.env.WF_BLOBS!) } });
configureWorkflows(ctx, { prefix: process.env.WF_PREFIX! });
setWorkflowDeps(ctx, { gateway: new HttpGateway(process.env.WF_GATEWAY!), blobs: new FsBlobStore(process.env.WF_BLOBS!) });
startWorkflowWorker(ctx, { workerId: "child-worker", leaseMs: 1500, lockDuration: 1500, stalledInterval: 500, retryBaseMs: 50 });
process.stdout.write("ready\n");
