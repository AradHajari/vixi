// A sandbox tunnel whose instance token control no longer accepts is dropped: on the `tunnels:<userId>` feed message and
// on the periodic re-check (a missed message). A reconnect with the new token works; other tunnels stay.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client, FakeInstance, fakeControl, startEdge, token, until, type FakeControl } from "./helpers.ts";

let control: FakeControl;
let E: Awaited<ReturnType<typeof startEdge>>;
const cleanups: Array<() => unknown> = [];

beforeEach(async () => {
  control = await fakeControl();
  control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
  control.tokens.set("inst-tok-u2", { userId: "u2", instanceId: "i2" });
});
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  await E?.edge.close();
  await control.close();
});

async function instance(tok: string) {
  const i = new FakeInstance();
  await i.connect(E.ws, tok);
  cleanups.push(() => i.close());
  return i;
}
const get = async (userId: string) => fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token(userId, "d1")}` } });

describe("instance token revocation", () => {
  it("drops the tunnel on the revocation feed, then a reconnect with the new token serves /u again", async () => {
    E = await startEdge(control);
    const a = await instance("inst-tok-u1");
    const b = await instance("inst-tok-u2");
    expect((await get("u1")).status).toBe(200);

    control.tokens.delete("inst-tok-u1");
    control.tokens.set("inst-tok-u1-new", { userId: "u1", instanceId: "i1" });
    const t0 = Date.now();
    E.bus.publish("hermes:revocations", "tunnels:u1");
    await until(() => a.closeCode !== null, 3000);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(a.closeCode).toBe(4003);
    expect(b.closeCode).toBeNull();
    expect(E.edge.metrics.tunnelsRevoked).toBe(1);

    await expect(new FakeInstance().connect(E.ws, "inst-tok-u1")).rejects.toMatchObject({ status: 401 });
    const again = await instance("inst-tok-u1-new");
    expect((await get("u1")).status).toBe(200);
    E.bus.publish("hermes:revocations", "tunnels:u1");
    await new Promise((r) => setTimeout(r, 200));
    expect(again.closeCode).toBeNull();
  });

  it("the periodic re-check closes a tunnel whose revocation message was missed", async () => {
    E = await startEdge(control, { tunnelRecheckMs: 150 });
    const a = await instance("inst-tok-u1");
    const b = await instance("inst-tok-u2");
    await new Promise((r) => setTimeout(r, 400));
    expect(a.closeCode).toBeNull();
    control.tokens.delete("inst-tok-u1");
    await until(() => a.closeCode !== null, 3000);
    expect(a.closeCode).toBe(4003);
    expect(b.closeCode).toBeNull();
  });

  it("keeps tunnels when control can't answer", async () => {
    E = await startEdge(control);
    const a = await instance("inst-tok-u1");
    await control.close();
    await E.edge.recheckTunnels();
    expect(a.closeCode).toBeNull();
    expect(E.edge.state.tunnels.get("u1")?.closed).toBe(false);
  });

  it("a revoked app device closes its client socket, not the sandbox tunnel", async () => {
    E = await startEdge(control);
    const a = await instance("inst-tok-u1");
    const c = new Client();
    await c.open(`${E.ws}/v1/connect`, ["bearer", await token("u1", "d1")]);
    cleanups.push(() => c.close());
    await c.waitFor((f) => f.ch === "presence");
    E.bus.publish("hermes:revocations", "revoke:d1");
    await until(() => !!c.closed, 3000);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.closeCode).toBeNull();
  });
});
