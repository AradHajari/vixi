// The edge signs a person's approval-card answer (x-hermes-approval-proof) so control can tell a real "Allow for project"
// from an instance granting itself one. A client can't send its own proof, and other requests carry none.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalProofKey } from "../src/approval-proof.ts";
import { EDGE_SECRET, FakeInstance, fakeControl, startEdge, token, type FakeControl, type ReqFrame } from "./helpers.ts";

let control: FakeControl;
let E: Awaited<ReturnType<typeof startEdge>>;
let inst: FakeInstance;
const seen: ReqFrame[] = [];

beforeEach(async () => {
  seen.length = 0;
  control = await fakeControl();
  control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
  E = await startEdge(control);
  inst = new FakeInstance((f, i) => { seen.push(f); i.reply(f.id, 200, { "content-type": "application/json" }, "{}"); });
  await inst.connect(E.ws, "inst-tok-u1");
});
afterEach(async () => { inst.close(); await E.edge.close(); await control.close(); });

async function post(path: string, body: unknown, extra: Record<string, string> = {}) {
  await fetch(`${E.http}/u${path}`, { method: "POST", headers: { authorization: `Bearer ${await token("u1", "d1")}`, "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  return seen.at(-1)!.headers["x-hermes-approval-proof"];
}

describe("approval proof", () => {
  it("signs a card answer on both answer routes with the user, request id and choice", async () => {
    for (const path of ["/v1/runs/run_1/approval", "/hermes-cloud/swarm/runs/run_1/approvals"]) {
      const proof = await post(path, { request_id: "rq1", choice: "session" });
      const m = /^v1\.(\d+)\.([A-Za-z0-9_-]{43})$/.exec(proof ?? "");
      expect(m, path).not.toBeNull();
      const want = createHmac("sha256", approvalProofKey(EDGE_SECRET)).update(`u1\n${m![1]}\nrq1\nsession`).digest("base64url");
      expect(m![2]).toBe(want);
    }
  });

  it("drops a client-sent proof and signs nothing else", async () => {
    expect(await post("/v1/runs/run_1/approval", { choice: "session" }, { "x-hermes-approval-proof": "v1.1.forged" })).toBeUndefined();
    expect(await post("/api/sessions", { request_id: "rq1", choice: "session" })).toBeUndefined();
  });
});
