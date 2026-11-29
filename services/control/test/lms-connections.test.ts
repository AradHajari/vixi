// lmsFor / lmsStatus: tokens from the user's Google and Canvas connections (vault), the Google refresh path, missing
// Classroom scopes, and LMS_MOCK_URL. Real hosts are rewritten to the mock-api fakes through ctx.fetch.
import { CLASSROOM_SCOPES } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLmsFake, LMS_MOCK_TOKENS } from "../../../packages/mock-api/src/lms";
import { listConnections, setConnection } from "../src/services/connections";
import { canvasGuard, lmsFor, lmsStatus, LmsNotConnected } from "../src/services/lms";
import { makeApp, signup, type TestApp } from "./helpers";

const fake = createLmsFake();
let base = "";
let t: TestApp;
const GRANT = ["openid", "email", ...CLASSROOM_SCOPES, "drive.readonly"];

beforeAll(async () => {
  base = await fake.listen();
  t = await makeApp({
    env: { GOOGLE_CLIENT_ID: "g-id", GOOGLE_CLIENT_SECRET: "g-secret" },
    fetch: (url, init) => {
      const u = url
        .replace("https://oauth2.googleapis.com/token", `${base}/google/token`)
        .replace("https://classroom.googleapis.com/v1", `${base}/classroom/v1`)
        .replace("https://www.googleapis.com/drive/v3", `${base}/drive/v3`)
        .replace("https://school.instructure.com", `${base}/canvas`);
      if (u === url) throw new Error(`unexpected fetch ${url}`);
      return fetch(u, init);
    },
  });
});
afterAll(async () => { await fake.close(); await t?.close(); });

async function connectClassroom(userId: string, scopes: string[], values: Record<string, string>) {
  const ref = await t.ctx.vault.put(userId, { service: "google_classroom", name: "teacher@school.test", values });
  await setConnection(t.ctx, userId, "google_classroom", { state: "connected", account: "teacher@school.test", vaultItemId: ref, scopes });
  return ref;
}

describe("lmsFor", () => {
  it("is not_connected without connections; status says so", async () => {
    const { auth } = await signup(t);
    await expect(lmsFor(t.ctx, auth.user.id, "classroom")).rejects.toMatchObject({ code: "not_connected" });
    await expect(lmsFor(t.ctx, auth.user.id, "canvas")).rejects.toBeInstanceOf(LmsNotConnected);
    expect(await lmsStatus(t.ctx, auth.user.id)).toEqual({ classroom: { connected: false, missingScopes: [] }, canvas: { connected: false, host: null } });
  });

  it("a partial Classroom grant (a permission unticked on the consent screen) asks to reconnect", async () => {
    const { auth } = await signup(t);
    await connectClassroom(auth.user.id, ["classroom.courses.readonly", "classroom.rosters.readonly", "drive.readonly"], { access_token: LMS_MOCK_TOKENS.classroom });
    const missing = ["classroom.coursework.students", "classroom.coursework.me", "classroom.profile.emails"];
    const err = await lmsFor(t.ctx, auth.user.id, "classroom").catch((e) => e);
    expect(err).toBeInstanceOf(LmsNotConnected);
    expect(err.code).toBe("missing_scopes");
    expect(err.missingScopes).toEqual(missing);
    expect((await lmsStatus(t.ctx, auth.user.id)).classroom).toEqual({ connected: true, missingScopes: missing });
    const c = (await listConnections(t.ctx, auth.user.id)).find((x) => x.id === "google_classroom")!;
    // Least privilege (UX-CONN-6, connections-scopes-telegram): the card stays connected and never says "reconnect" for a
    // missing permission; the agent asks for it in chat (lmsFor above throws missing_scopes) and the Allow button re-consents.
    expect(c).toMatchObject({ state: "connected" });
    expect(c.needsReconnect).toBeUndefined();
    // The plain Google connection is untouched by Classroom: no reconnect nag for non-teachers.
    expect((await listConnections(t.ctx, auth.user.id)).find((x) => x.id === "google")!.needsReconnect).toBeUndefined();
  });

  it("connects through the Google OAuth app's existing redirect URI and the flow state", async () => {
    const { auth, headers } = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/google_classroom/start", headers });
    expect(st.statusCode).toBe(200);
    const u = new URL(st.json().url);
    expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/v1/oauth/callback/google");
    expect(u.searchParams.get("include_granted_scopes")).toBe("true");
    expect(u.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/classroom.coursework.students");
    expect(u.searchParams.get("scope")).not.toContain("gmail");
    const state = u.searchParams.get("state")!;
    expect((await t.app.inject({ method: "GET", url: `/v1/oauth/callback/google_classroom?code=${LMS_MOCK_TOKENS.code}&state=${state}` })).statusCode).toBe(404);
    const cb = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/google?code=${LMS_MOCK_TOKENS.code}&state=${state}` });
    expect(cb.statusCode).toBe(200);
    expect(cb.body).toContain("Google Classroom connected");
    const list = await listConnections(t.ctx, auth.user.id);
    expect(list.find((x) => x.id === "google_classroom")).toMatchObject({ state: "connected" });
    expect(list.find((x) => x.id === "google")!.state).toBe("not_connected");
    expect(await lmsStatus(t.ctx, auth.user.id)).toMatchObject({ classroom: { connected: true, missingScopes: [] } });
    expect(await (await lmsFor(t.ctx, auth.user.id, "classroom")).roster("c-alg3")).toHaveLength(6);
  });

  it("refreshes an expired Google token through the connection and stores it", async () => {
    const { auth } = await signup(t);
    const ref = await connectClassroom(auth.user.id, GRANT, {
      access_token: "stale-token", refresh_token: LMS_MOCK_TOKENS.refresh, expires_in: "3599", obtained_at: new Date(t.clock.now()).toISOString(),
    });
    const a = await lmsFor(t.ctx, auth.user.id, "classroom");
    // The token looks fresh (not expired by clock), the API says 401 → forced refresh → retry succeeds.
    expect((await a.courses()).map((c) => c.id)).toEqual(["c-alg3", "c-geo5", "c-calc"]);
    const stored = await t.ctx.vault.get(auth.user.id, ref);
    expect(stored.values.access_token).toMatch(/^mock-g-/);
    expect(stored.values.refresh_token).toBe(LMS_MOCK_TOKENS.refresh);
    // Later calls reuse the cached token (no second refresh).
    const before = fake.requests.filter((r) => r.path === "/google/token").length;
    expect(await a.roster("c-alg3")).toHaveLength(6);
    const doc = await a.downloadAttachment("drive:drv-3");
    expect(doc.mime).toBe("application/pdf");
    expect(fake.requests.filter((r) => r.path === "/google/token").length).toBe(before);
    expect(await lmsStatus(t.ctx, auth.user.id)).toMatchObject({ classroom: { connected: true, missingScopes: [] } });
  });

  it("uses the Canvas secret connection (domain + token)", async () => {
    const { auth } = await signup(t);
    const ref = await t.ctx.vault.put(auth.user.id, { service: "canvas", name: "school.instructure.com", values: { domain: "school", token: LMS_MOCK_TOKENS.canvas } });
    await setConnection(t.ctx, auth.user.id, "canvas", { state: "connected", account: "school.instructure.com", vaultItemId: ref });
    const a = await lmsFor(t.ctx, auth.user.id, "canvas");
    expect((await a.courses()).map((c) => c.name)).toEqual(["Period 3 Algebra", "Period 5 Geometry"]);
    expect((await lmsStatus(t.ctx, auth.user.id)).canvas).toEqual({ connected: true, host: "school.instructure.com" });
    const def = (await listConnections(t.ctx, auth.user.id)).find((c) => c.id === "canvas")!;
    expect(def).toMatchObject({ kind: "secret", state: "connected", fields: [{ name: "domain", secret: false }, { name: "token", secret: true }] });
    expect(def.help).toMatch(/Account → Settings/);
  });
});

describe("Canvas SSRF guard (item 120)", () => {
  it("refuses a private Canvas host before connecting, and a redirect to one", async () => {
    const { auth } = await signup(t);
    const connect = async (domain: string) => {
      const ref = await t.ctx.vault.put(auth.user.id, { service: "canvas", name: domain, values: { domain, token: "tok" } });
      await setConnection(t.ctx, auth.user.id, "canvas", { state: "connected", account: domain, vaultItemId: ref });
    };
    const seen: string[] = [];
    const fetchSpy = (async (url: string) => { seen.push(url); return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }); }) as typeof fetch;
    await connect("169.254.169.254");
    await expect((await lmsFor(t.ctx, auth.user.id, "canvas", { fetch: fetchSpy })).courses()).rejects.toMatchObject({ code: "invalid" });
    expect(seen).toEqual([]);   // never connected (no timing oracle)
    // A public host (DNS stubbed for the test) that redirects to the metadata address: the hop is refused.
    await connect("school.instructure.com");
    const guard = (url: string) => (new URL(url).hostname === "school.instructure.com" ? Promise.resolve() : canvasGuard(url));
    await expect((await lmsFor(t.ctx, auth.user.id, "canvas", { fetch: fetchSpy, guard })).courses()).rejects.toMatchObject({ code: "invalid" });
    expect(seen.every((u) => u.startsWith("https://school.instructure.com/"))).toBe(true);
  });
});

describe("LMS_MOCK_URL", () => {
  let m: TestApp;
  beforeAll(async () => { m = await makeApp({ env: { LMS_MOCK_URL: base }, fetch: (url, init) => fetch(url, init) }); });
  afterAll(async () => { await m?.close(); });

  it("points both adapters at the fakes without any connection", async () => {
    const { auth } = await signup(m);
    expect((await (await lmsFor(m.ctx, auth.user.id, "classroom")).listSubmissions("c-alg3", "cw-quad"))).toHaveLength(6);
    expect((await (await lmsFor(m.ctx, auth.user.id, "canvas")).listSubmissions("101", "301"))).toHaveLength(6);
    expect((await lmsStatus(m.ctx, auth.user.id)).classroom.connected).toBe(true);
  });
});
