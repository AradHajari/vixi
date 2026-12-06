// Dev tool: one account, ask to wake every 60 s until staging admits it (max 45 min), then sleep it again.
// At capacity the wake answers 202 with `queue` (in line): that is not capacity yet, so keep waiting.
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { randomBytes } from "node:crypto";

const [api, edge] = process.argv.slice(2);
const key = deviceKeyFromSeed(randomBytes(32));
const c = new HermesClient({ apiUrl: api!, edgeUrl: edge!, store: memoryStore(), deviceKey: async () => key, device: { name: "capacity probe", platform: "web" } });
await c.signup(`probe-cap-${Date.now().toString(36)}@hermes.test`, "probe-password-123", "Probe");
const t0 = Date.now();
while (Date.now() - t0 < 45 * 60_000) {
  try {
    const s = await c.wake();
    if (s.queue) {
      console.log(new Date().toISOString(), `in line: #${s.queue.position}, eta ${s.queue.etaSec ?? "unknown"} s`);
    } else {
      console.log(new Date().toISOString(), "capacity OK:", s.status);
      await c.sleep(true).catch(() => undefined);
      process.exit(0);
    }
  } catch (e) {
    console.log(new Date().toISOString(), "wake", (e as { status?: number }).status, (e as Error).message);
  }
  await new Promise((r) => setTimeout(r, 60_000));
}
process.exit(1);
