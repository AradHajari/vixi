import { generateKeyPairSync } from "node:crypto";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { describe, expect, it } from "vitest";
import { agentLinkUrl, agentPathUrl, appleAppSiteAssociation, assetLinks } from "@/lib/app-links";
import { isAllowedPushUrl } from "@/lib/push";
import { ApnsSender, apnsPayload, DeviceGoneError, FcmSender, fcmMessage, PlatformPushSender, type Http2Request } from "@/lib/push-transports";

const AGENTS = "https://agents.vixi.test";
const OWN = "https://k3j9x2.agents.vixi.test";

describe("association files", () => {
  it("serves applinks for <TEAM>.dev.tavix.vixi on /open/* only when the team id is valid", () => {
    expect(appleAppSiteAssociation("ABCDE12345")).toEqual({
      applinks: { details: [{ appIDs: ["ABCDE12345.dev.tavix.vixi"], components: [{ "/": "/open/*", comment: "Open a page in Vixi" }] }] },
    });
    for (const bad of [undefined, "", "abc", "ABCDE12345X", "ABCDE-1234"]) expect(appleAppSiteAssociation(bad)).toBeNull();
  });

  it("serves assetlinks for dev.tavix.vixi with every valid fingerprint, or nothing", () => {
    const fp = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(":");
    const links = assetLinks(` ${fp} , ${fp.toUpperCase()}`) as { target: { package_name: string; sha256_cert_fingerprints: string[] } }[];
    expect(links[0]?.target.package_name).toBe("dev.tavix.vixi");
    expect(links[0]?.target.sha256_cert_fingerprints).toEqual([fp.toUpperCase(), fp.toUpperCase()]);
    expect(assetLinks(undefined)).toBeNull();
    expect(assetLinks("AA:BB")).toBeNull();
    expect(assetLinks(`${fp},nope`)).toBeNull();
  });
});

describe("/open redirects", () => {
  it("maps /open/<path> onto the agent and never off it", () => {
    expect(agentPathUrl(OWN, "/sessions/42", "?x=1")).toBe(`${OWN}/sessions/42?x=1`);
    expect(agentPathUrl(OWN, "/", "")).toBe(`${OWN}/`);
    for (const bad of ["//evil.test/x", "/%2F%2Fevil.test", "/%5cevil.test", "/\\evil.test", "/a\u0000b"]) {
      expect(agentPathUrl(OWN, bad, "")).toBeNull();
    }
  });

  it("follows /open?url= only for agent URLs on this deployment", () => {
    expect(agentLinkUrl(`${OWN}/sessions/1`, AGENTS)).toBe(`${OWN}/sessions/1`);
    for (const bad of [
      null,
      "https://evil.test/",
      "https://k3j9x2.agents.vixi.test.evil.test/",
      "http://k3j9x2.agents.vixi.test/",
      "https://k3j9x2.agents.vixi.test:444/",
      "https://a.b.agents.vixi.test/",
      "https://user:pw@k3j9x2.agents.vixi.test/",
      "https://agents.vixi.test/",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(agentLinkUrl(bad, AGENTS)).toBeNull();
    }
  });
});

describe("push payloads", () => {
  const p = { title: "Vixi", body: "Draft ready", url: `${OWN}/sessions/42`, category: "approval" };

  it("puts url as a top-level APNs key, outside aps", () => {
    expect(apnsPayload(p)).toEqual({ aps: { alert: { title: "Vixi", body: "Draft ready" }, sound: "default", category: "approval" }, url: p.url });
    expect(apnsPayload({ title: "a", body: "b" })).toEqual({ aps: { alert: { title: "a", body: "b" }, sound: "default" } });
  });

  it("puts url in the FCM data map, as a string", () => {
    const m = fcmMessage("tok", p) as { message: { token: string; data: Record<string, string>; notification: unknown } };
    expect(m.message.token).toBe("tok");
    expect(m.message.notification).toEqual({ title: "Vixi", body: "Draft ready" });
    expect(m.message.data).toEqual({ url: p.url, category: "approval" });
    expect((fcmMessage("t", { title: "a", body: "b" }) as { message: Record<string, unknown> }).message.data).toBeUndefined();
  });

  it("accepts agent URLs, agent paths and vixi:// links only", () => {
    for (const ok of [`${OWN}/x`, "/sessions/42", "vixi://open?url=x", "vixi://settings"]) expect(isAllowedPushUrl(ok, OWN)).toBe(true);
    for (const bad of ["https://evil.test/", "//evil.test/x", "/\\evil", "https://other1.agents.vixi.test/", "javascript:alert(1)", "https://u:p@k3j9x2.agents.vixi.test/"]) {
      expect(isAllowedPushUrl(bad, OWN)).toBe(false);
    }
  });
});

describe("APNs sender", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const token = "a".repeat(64);

  it("sends a token-authenticated alert to the device with url beside aps", async () => {
    const calls: { origin: string; headers: Record<string, string>; body: string }[] = [];
    const request: Http2Request = async (origin, headers, body) => {
      calls.push({ origin, headers, body });
      return { status: 200, body: "" };
    };
    const s = new ApnsSender({ keyId: "KEY1234567", teamId: "TEAM123456", privateKey: pem, bundleId: "dev.tavix.vixi", production: false }, request);
    await s.send({ platform: "ios", token }, { title: "t", body: "b", url: "/sessions/1" });
    await s.send({ platform: "ios", token }, { title: "t2", body: "b2" });
    const c = calls[0];
    expect(c?.origin).toBe("https://api.sandbox.push.apple.com");
    expect(c?.headers[":path"]).toBe(`/3/device/${token}`);
    expect(c?.headers["apns-topic"]).toBe("dev.tavix.vixi");
    expect(c?.headers["apns-push-type"]).toBe("alert");
    const jwt = (c?.headers.authorization ?? "").replace(/^bearer /, "");
    expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: "ES256", kid: "KEY1234567" });
    expect(decodeJwt(jwt).iss).toBe("TEAM123456");
    expect(JSON.parse(c?.body ?? "{}")).toMatchObject({ url: "/sessions/1", aps: { alert: { title: "t" } } });
    // The provider token is reused.
    expect(calls[1]?.headers.authorization).toBe(c?.headers.authorization);
  });

  it("reports gone devices so they can be forgotten", async () => {
    const s = new ApnsSender({ keyId: "K", teamId: "T", privateKey: pem, bundleId: "b", production: true }, async () => ({
      status: 410,
      body: JSON.stringify({ reason: "Unregistered" }),
    }));
    await expect(s.send({ platform: "ios", token }, { title: "t", body: "b" })).rejects.toBeInstanceOf(DeviceGoneError);
    const flaky = new ApnsSender({ keyId: "K", teamId: "T", privateKey: pem, bundleId: "b", production: true }, async () => ({
      status: 500,
      body: JSON.stringify({ reason: "InternalServerError" }),
    }));
    await expect(flaky.send({ platform: "ios", token }, { title: "t", body: "b" })).rejects.not.toBeInstanceOf(DeviceGoneError);
  });
});

describe("FCM sender", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = {
    project_id: "vixi-test",
    client_email: "push@vixi-test.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };

  it("gets an OAuth token with a signed assertion, then sends with url in data", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (String(url).includes("oauth2")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      return Response.json({ name: "projects/vixi-test/messages/1" });
    }) as typeof fetch;
    const s = new FcmSender(account, fetchImpl);
    await s.send({ platform: "android", token: "fcm-tok" }, { title: "t", body: "b", url: "vixi://settings" });
    await s.send({ platform: "android", token: "fcm-tok" }, { title: "t", body: "b" });
    expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
    const assertion = new URLSearchParams(String(calls[0]?.init.body)).get("assertion") ?? "";
    expect(decodeJwt(assertion)).toMatchObject({ iss: account.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging" });
    expect(calls[1]?.url).toBe("https://fcm.googleapis.com/v1/projects/vixi-test/messages:send");
    expect(new Headers(calls[1]?.init.headers).get("authorization")).toBe("Bearer ya29.test");
    expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({ message: { token: "fcm-tok", data: { url: "vixi://settings" } } });
  });

  it("reports unregistered tokens as gone", async () => {
    const fetchImpl = (async (url: string | URL | Request) =>
      String(url).includes("oauth2")
        ? Response.json({ access_token: "x", expires_in: 3600 })
        : new Response(JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }), { status: 404 })) as typeof fetch;
    await expect(new FcmSender(account, fetchImpl).send({ platform: "android", token: "t" }, { title: "t", body: "b" })).rejects.toBeInstanceOf(
      DeviceGoneError,
    );
  });

  it("routes by platform and falls back for unconfigured ones", async () => {
    const seen: string[] = [];
    const mk = (name: string) => ({
      async send() {
        seen.push(name);
      },
    });
    const s = new PlatformPushSender({ ios: mk("apns") }, mk("log"));
    await s.send({ platform: "ios", token: "x" }, { title: "t", body: "b" });
    await s.send({ platform: "android", token: "x" }, { title: "t", body: "b" });
    expect(seen).toEqual(["apns", "log"]);
  });
});
