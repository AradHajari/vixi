// Dev tool: sign up and report instance status / wake errors (e.g. capacity) without chatting.
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { randomBytes } from "node:crypto";

const [api, edge] = process.argv.slice(2);
const key = deviceKeyFromSeed(randomBytes(32));
const c = new HermesClient({ apiUrl: api!, edgeUrl: edge!, store: memoryStore(), deviceKey: async () => key, device: { name: "probe", platform: "web" } });
await c.signup(`probe-${Date.now().toString(36)}@hermes.test`, "probe-password-123", "Probe");
for (let i = 0; i < 4; i++) {
  console.log("instance", JSON.stringify(await c.instance()));
  try { console.log("wake", JSON.stringify(await c.wake())); } catch (e) { console.log("wake ERR", (e as { status?: number }).status, (e as { code?: string }).code, (e as Error).message); }
  await new Promise((r) => setTimeout(r, 3000));
}
await c.sleep(true).catch(() => undefined);
