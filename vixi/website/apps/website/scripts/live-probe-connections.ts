// Dev tool: inspect connection flows on a live control API (no instance needed).
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { randomBytes } from "node:crypto";

const [api, edge] = process.argv.slice(2);
const key = deviceKeyFromSeed(randomBytes(32));
const c = new HermesClient({ apiUrl: api!, edgeUrl: edge!, store: memoryStore(), deviceKey: async () => key, device: { name: "probe", platform: "web" } });
await c.signup(`probe-${Date.now().toString(36)}@hermes.test`, "probe-password-123", "Probe");
const show = (l: string, v: unknown) => console.log(l, JSON.stringify(v).slice(0, 600));
const tryit = async (l: string, f: () => Promise<unknown>) => { try { show(l, await f()); } catch (e) { show(l + " ERR", { status: (e as { status?: number }).status, code: (e as { code?: string }).code, msg: (e as Error).message }); } };
show("connections", (await c.connections()).map((x) => [x.id, x.kind, x.state, x.configured]));
await tryit("start telegram", () => c.startConnection("telegram"));
await tryit("pending creds", () => c.credentialRequests());
await tryit("start codex", () => c.startConnection("codex"));
await tryit("start claude_code", () => c.startConnection("claude_code"));
{
  const tg = await c.startConnection("telegram") as { requestId: string };
  await tryit("fulfil telegram", () => c.fulfilCredential(tg.requestId, { bot_token: "123456:fake-e2e" }));
  const cc = await c.startConnection("claude_code") as { flowId: string };
  await tryit("complete claude", () => c.completeConnection("claude_code", { flowId: cc.flowId, token: "sk-ant-oat01-fake-e2e-token" }));
  show("after", (await c.connections()).filter((x) => x.state !== "not_connected").map((x) => [x.id, x.state, x.account]));
  await tryit("vault2", () => c.vault());
  const dc = await c.startConnection("codex") as { flowId: string };
  await tryit("poll codex", () => c.pollConnection("codex", dc.flowId));
  await tryit("devices", () => c.devices());
  await tryit("disconnect telegram", () => c.disconnect("telegram"));
}
await tryit("start github", () => c.startConnection("github"));
await tryit("start google", () => c.startConnection("google"));
await tryit("start whatsapp", () => c.startConnection("whatsapp"));
await tryit("engine", () => c.codingEngine());
await tryit("mandates", () => c.mandates());
await tryit("vault", () => c.vault());
await tryit("settings", () => c.settings());
await tryit("magic", () => c.magicStart("probe-x@hermes.test"));
await tryit("sleep", () => c.sleep(true));
