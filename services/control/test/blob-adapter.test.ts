// Enterprise raw files on the shared control blob store (services/blobs.ts): knowledge uploads, workflow files and
// teammate mailbox attachments all go through ControlBlobAdapter (putBlob/getBlob/deleteBlob unchanged) into the shared
// control driver (fs locally, R2 in production; MemoryBlobDriver here).
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import { BlobStore, MemoryBlobDriver } from "../src/services/blobs";
import { ControlBlobAdapter, controlKey, kdeps } from "../src/services/knowledge";
import { wdeps } from "../src/services/workflows/deps";
import { signGeneric } from "../src/integrations/email/inbound";
import { idleDeliveries } from "../src/services/agents";
import { makeApp, MutableClock, type TestApp } from "./helpers";
import { setupOrg, upload } from "./knowledge-helpers";
import { createAgent, fakeEdge } from "./work-helpers";

describe("ControlBlobAdapter (unit)", () => {
  const driver = new MemoryBlobDriver();
  const store = new BlobStore(driver, { signingSecret: "s".repeat(32), ttlSec: 60, baseUrl: "http://api.test" });
  const a = new ControlBlobAdapter(store);

  it("round-trips bytes and mime under the same key", async () => {
    await a.putBlob("knowledge/o/s/doc-1", new Uint8Array([1, 2, 3]), "application/pdf");
    expect(driver.objects.get("knowledge/o/s/doc-1")?.mime).toBe("application/pdf");
    const b = await a.getBlob("knowledge/o/s/doc-1");
    expect([...b!.bytes]).toEqual([1, 2, 3]);
    await a.deleteBlob("knowledge/o/s/doc-1");
    expect(await a.getBlob("knowledge/o/s/doc-1")).toBeNull();
  });

  it("keys the control store can't hold (spaces, colons, long) are hashed deterministically", async () => {
    const odd = `knowledge/o/s/github:owner/repo#README.md ${"x".repeat(300)}`;
    expect(controlKey(odd)).toMatch(/^kx\/[0-9a-f]{64}$/);
    expect(controlKey(odd)).toBe(controlKey(odd));
    await a.putBlob(odd, new TextEncoder().encode("hi"), "text/plain");
    expect(new TextDecoder().decode((await a.getBlob(odd))!.bytes)).toBe("hi");
    await a.deleteBlob(odd);
    expect(await a.getBlob(odd)).toBeNull();
  });
});

describe("knowledge, workflows and mail use blobs.ts", () => {
  const SECRET = "inbound-secret-0123456789";
  const edge = fakeEdge({ autoEnd: true });
  const clock = new MutableClock(Date.now());
  let t: TestApp;
  let driver: MemoryBlobDriver;
  beforeAll(async () => {
    t = await makeApp({ clock, fetch: edge.handler, env: { WORK_MAIL_INBOUND_SECRET: SECRET, MAX_AWAKE_INSTANCES: "1000" } });
    driver = t.ctx.blobs.driver as MemoryBlobDriver;
  });
  afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

  it("the knowledge and workflow stores are the adapter over ctx.blobs", () => {
    expect(kdeps(t.ctx).blobs).toBeInstanceOf(ControlBlobAdapter);
    expect((kdeps(t.ctx).blobs as ControlBlobAdapter).store).toBe(t.ctx.blobs);
    expect(wdeps(t.ctx).blobs).toBe(kdeps(t.ctx).blobs);
  });

  it("all three paths land in the control driver and read back", async () => {
    const { owner, orgId } = await setupOrg(t);
    // knowledge upload → GET file
    const spaces = (await t.app.inject({ method: "GET", url: "/v1/spaces", headers: owner.headers })).json() as { spaces: Array<{ id: string; kind: string }> };
    const spaceId = spaces.spaces.find((s) => s.kind === "company")!.id;
    const docId = (await upload(t, owner, spaceId, "handbook.md", "# Travel\nBook trains.")).document.id;
    expect([...driver.objects.keys()].some((k) => k.startsWith(`knowledge/${orgId}/${spaceId}/`))).toBe(true);
    const file = await t.app.inject({ method: "GET", url: `/v1/knowledge/documents/${docId}/file`, headers: owner.headers });
    expect(file.statusCode).toBe(200);
    expect(file.body).toContain("Book trains.");

    // workflow file → GET
    const wf = await t.app.inject({ method: "POST", url: "/v1/workflows/files", headers: owner.headers, payload: { filename: "q 1.csv", contentBase64: Buffer.from("q,a\n1,2").toString("base64"), mime: "text/csv" } });
    expect(wf.statusCode, wf.body).toBe(201);
    const fileId = wf.json().fileId as string;
    expect(driver.objects.get(controlKey(fileId))?.mime).toBe("text/csv");
    const back = await t.app.inject({ method: "GET", url: `/v1/workflows/files?fileId=${encodeURIComponent(fileId)}`, headers: owner.headers });
    expect(back.body).toBe("q,a\n1,2");
    // evidence (engine.ts key shape) through the workflow deps
    const ev = `${orgId}/workflows/run-1/evidence/node-1.json`;
    await wdeps(t.ctx).blobs.putBlob(ev, new TextEncoder().encode("{\"ok\":true}"), "application/json");
    expect(driver.objects.get(ev)?.body.toString()).toBe("{\"ok\":true}");

    // mailbox attachment (inbound webhook) → stored under mail/<org>/<agent>/…
    const penny = await createAgent(t, owner as never, { name: "Penny", job: "Finance ops: invoices." });
    const ts = String(Math.floor(clock.now() / 1000));
    const body = JSON.stringify({ from: "vendor@partner.test", to: [penny.mailbox], subject: "Invoice", text: "attached", messageId: "<b1@partner.test>",
      attachments: [{ name: "inv.csv", mime: "text/csv", contentBase64: Buffer.from("a,b").toString("base64") }] });
    const r = await t.app.inject({ method: "POST", url: "/v1/integrations/email/inbound", headers: { "content-type": "application/json", "x-tavix-timestamp": ts, "x-tavix-signature": signGeneric(SECRET, ts, body) }, payload: body });
    expect(r.statusCode, r.body).toBe(200);
    const key = [...driver.objects.keys()].find((k) => k.startsWith(`mail/${orgId}/${penny.id}/`));
    expect(key).toMatch(/\/inv\.csv$/);
    expect(driver.objects.get(key!)!.body.toString()).toBe("a,b");
  });
});
