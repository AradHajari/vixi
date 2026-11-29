// Entry of the self-hosting kit's `canary` service (dist/sandbox-canary.mjs): the sandbox firewall's test listener.
// It needs no setting and no secret.
import { startCanary } from "./sandbox-firewall";

startCanary();
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => process.exit(0));
