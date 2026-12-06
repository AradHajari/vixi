// Dev tool: sign up on a live API, wait for the instance, and print raw chat events for a few scenarios:
// a tool turn, a second turn in the same session, and a new chat right after an aborted (stopped) one.
// Usage: pnpm --filter @hermes/mock-api exec tsx ../../apps/website/scripts/live-probe.ts <apiUrl> <edgeUrl>
import { HermesClient, deviceKeyFromSeed, memoryStore, type ChatEvent } from "@hermes/client";
import { randomBytes } from "node:crypto";

const [api, edge] = process.argv.slice(2);
const key = deviceKeyFromSeed(randomBytes(32));
const c = new HermesClient({ apiUrl: api!, edgeUrl: edge!, store: memoryStore(), deviceKey: async () => key, device: { name: "probe", platform: "web" } });
await c.signup(`probe-${Date.now().toString(36)}@hermes.test`, "probe-password-123", "Probe");
const t0 = Date.now();
while ((await c.instance()).status !== "running") {
  if (Date.now() - t0 > 180_000) throw new Error("not running");
  await new Promise((r) => setTimeout(r, 2000));
}
console.log("running after", Date.now() - t0, "ms");

async function turn(label: string, sid: string, msg: string, abortAfterMs?: number) {
  const ac = new AbortController();
  const t = Date.now();
  let text = "";
  const types: string[] = [];
  let runId = "";
  if (abortAfterMs) setTimeout(async () => {
    if (process.env.PROBE_STOP === "1" && runId) console.log(`  [${label}] stopRun`, await c.stopRun(runId).catch((e) => String(e)));
    ac.abort();
  }, abortAfterMs);
  try {
    await c.chat(sid, msg, (e: ChatEvent) => {
      const id = (e.raw as { run_id?: string } | null)?.run_id;
      if (id && !runId) runId = id;
      if (e.type === "assistant.delta") text += (e as { delta: string }).delta;
      else console.log(`  [${label}] +${Date.now() - t}ms ${e.type} ${JSON.stringify(e.raw).slice(0, 300)}`);
      if (types[types.length - 1] !== e.type) types.push(e.type);
    }, ac.signal);
  } catch (e) { console.log(`  [${label}] threw`, (e as Error).name, (e as Error).message); }
  console.log(`[${label}] ${types.join(" > ")} | delta text: ${JSON.stringify(text.slice(0, 120))}`);
}

const mode = process.argv[4] ?? "turns";
if (mode === "rename") {
  const sid = (await c.createSession()).id;
  await turn("hello", sid, "Say hello in three words.");
  for (const body of [{ title: "Renamed A" }, { name: "Renamed B" }]) {
    try {
      const r = await c.request<unknown>("edge", `/u/api/sessions/${encodeURIComponent(sid)}`, { method: "PATCH", json: body });
      console.log("PATCH", JSON.stringify(body), "->", JSON.stringify(r).slice(0, 300));
    } catch (e) { console.log("PATCH", JSON.stringify(body), "ERR", (e as { status?: number }).status, (e as Error).message); }
    console.log("  GET title:", JSON.stringify((await c.session(sid)).title), "| list:", JSON.stringify((await c.sessions()).find((x) => x.id === sid)?.title));
  }
  await new Promise((r) => setTimeout(r, 8000));
  console.log("after 8s list:", JSON.stringify((await c.sessions()).find((x) => x.id === sid)?.title));
  await c.sleep(true);
  process.exit(0);
}
if (mode === "hello") {
  await turn("hello", (await c.createSession()).id, "Say hello in three words.");
  await c.sleep(true);
  process.exit(0);
}
if (mode === "aborts") {
  for (const i of [1, 2]) await turn(`abort${i}`, (await c.createSession()).id, "Write a 1500-word story about a lighthouse keeper, in many short paragraphs.", 12_000);
  const s3 = (await c.createSession()).id;
  await turn("after-2-aborts", s3, "Say hello in three words.");
  await new Promise((r) => setTimeout(r, 30_000));
  await turn("after-30s", s3, "Say hello in three words.");
  await c.sleep(true);
  process.exit(0);
}
const s1 = (await c.createSession()).id;
await turn("t1", s1, "Use your terminal tool to run `echo hermes-e2e` and tell me the output.");
await turn("t2-same-session", s1, "Reply with only a fenced ```python code block that defines a function greet(name) returning a greeting. No prose.");
const s2 = (await c.createSession()).id;
await turn("t3-aborted", s2, "Write a 1500-word story about a lighthouse keeper, in many short paragraphs.", 15_000);
const s3 = (await c.createSession()).id;
await turn("t4-after-abort", s3, "Say hello in three words.");
await new Promise((r) => setTimeout(r, 20_000));
await turn("t5-after-wait", s3, "Say hello in three words.");
if (mode === "turns") console.log("messages s1", JSON.stringify((await c.messages(s1)).map((m) => [m.role, String(m.content).slice(0, 60)])));
await c.sleep(true);
console.log("slept");
