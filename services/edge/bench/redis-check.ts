// Checks a running edge (e.g. the Docker image) against real Redis: user events reach the socket and
// a revocation closes it. Usage: EDGE_URL=http://127.0.0.1:18090 JWT_SECRET=... REDIS_CLI="docker exec <redis> redis-cli" tsx bench/redis-check.ts
import { execSync } from "node:child_process";
import { SignJWT } from "jose";
import { Client } from "../test/helpers.ts";

const edge = process.env.EDGE_URL ?? "http://127.0.0.1:8080";
const secret = process.env.JWT_SECRET!;
const cli = process.env.REDIS_CLI ?? "redis-cli";
const dev = `dev-check-${Date.now()}`;
const jwt = await new SignJWT({ did: dev, typ: "access" }).setProtectedHeader({ alg: "HS256" }).setSubject("user-check").setExpirationTime("5m").sign(new TextEncoder().encode(secret));

const c = new Client();
await c.open(`${edge.replace(/^http/, "ws")}/v1/connect`, ["bearer", jwt]);
const presence = await c.waitFor((f) => f.ch === "presence", 8000);
console.log("presence", JSON.stringify(presence));
await new Promise((r) => setTimeout(r, 200));
execSync(`${cli} publish hermes:user:user-check '{"ch":"events","kind":"run_done","body":{"runId":"r1"}}'`);
console.log("event", JSON.stringify(await c.waitFor((f) => f.ch === "events", 3000)));
const t0 = Date.now();
execSync(`${cli} publish hermes:revocations revoke:${dev}`);
while (!c.closed && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10));
console.log("revocation", JSON.stringify({ closed: !!c.closed, code: c.closed?.code, ms: c.closed ? c.closed.at - t0 : null }));
const r = await fetch(`${edge}/u/api/sessions`, { headers: { authorization: `Bearer ${jwt}` } });
console.log("http_after_revoke", r.status);
process.exit(c.closed?.code === 4003 && r.status === 401 ? 0 : 1);
