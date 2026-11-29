import { b64url, DEVICE_KEY, HermesApiError, memoryStore, TOKENS_KEY } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { sameOriginRuntime } from "./env";
import { errorMessage, forgetDeviceKeyOnSignOut, inlineRuntime, needsUpdate, serialDeviceKey, UPDATE_TO_SIGN_IN } from "./hermes";

describe("client_update_required", () => {
  it("the 426 from the server becomes the friendly refresh message", () => {
    const e = new HermesApiError(426, "client_update_required", "Please update Vixi AI to sign in.");
    expect(errorMessage(e)).toBe(UPDATE_TO_SIGN_IN);
    expect(errorMessage(e)).toMatch(/Refresh this page/);
    expect(needsUpdate(e)).toBe(true);
  });
  it("the SSO redirect text (/auth/callback?error=) is recognised too, other errors are not", () => {
    expect(needsUpdate("Please update Vixi AI to sign in.")).toBe(true);
    expect(needsUpdate("Sign-in link expired")).toBe(false);
    expect(needsUpdate(new HermesApiError(401, "unauthorized", "Wrong email or password."))).toBe(false);
  });
});

describe("schema errors", () => {
  it("a schema rejection (details.fields from parse()) never shows the raw schema text", () => {
    const e = new HermesApiError(400, "invalid", "email: Invalid email");
    e.details = { fields: [{ path: "email", code: "invalid_string" }] };
    expect(errorMessage(e)).toBe("Check what you entered and try again.");
    expect(errorMessage(e)).not.toContain("email:");
  });
  it("hand-written invalid messages (no details.fields) keep their reason", () => {
    const m = "job: a job description is required (or pick a template)";
    expect(errorMessage(new HermesApiError(400, "invalid", m))).toBe(m);
    const sso = "Add a break-glass owner before enforcing SSO";
    expect(errorMessage(new HermesApiError(400, "invalid", sso))).toBe(sso);
  });
  it("other server copy is kept", () => {
    expect(errorMessage(new HermesApiError(404, "not_found", "Session not found"))).toBe("Session not found");
  });
});

describe("browser device key follows sign-out (privacy: no key shared by two accounts)", () => {
  it("deleting the tokens deletes the key seed; the next load makes a new key", async () => {
    const store = forgetDeviceKeyOnSignOut(memoryStore());
    let n = 0;
    const random = (len: number) => new Uint8Array(len).fill(++n);
    const load = serialDeviceKey(store, random);
    const [a, b] = await Promise.all([load(), load()]);
    expect(a.publicKey).toBe(b.publicKey); // one key for concurrent first uses
    await store.set(TOKENS_KEY, "{}");
    await store.delete("other");
    expect((await load()).publicKey).toBe(a.publicKey); // other deletions keep it
    await store.delete(TOKENS_KEY);                        // sign-out
    expect(await store.get(DEVICE_KEY)).toBeNull();
    expect((await load()).publicKey).not.toBe(a.publicKey);
  });

  it("a tab following another tab's sign-out keeps the key a new sign-in may already be bound to", async () => {
    const store = forgetDeviceKeyOnSignOut(memoryStore());
    const load = serialDeviceKey(store, (len) => new Uint8Array(len).fill(3));
    await store.delete(TOKENS_KEY);                        // signed out elsewhere: nothing stored
    const started = await load();                          // a new sign-in (SSO start) binds this key
    await store.delete(TOKENS_KEY);                        // the second tab's clear() after the broadcast
    expect(await store.get(DEVICE_KEY)).not.toBeNull();
    expect((await load()).publicKey).toBe(started.publicKey);
  });

  it("a key replaced in the store by another tab is picked up, not served from a cache", async () => {
    const store = forgetDeviceKeyOnSignOut(memoryStore());
    const load = serialDeviceKey(store, (len) => new Uint8Array(len).fill(7));
    const first = await load();
    await store.set(DEVICE_KEY, b64url(new Uint8Array(32).fill(9)));
    expect((await load()).publicKey).not.toBe(first.publicKey);
  });
});

describe("inlineRuntime (the app layout's <meta name=vixi-runtime>)", () => {
  const doc = (content: string | null) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) }) as unknown as Document;
  it("reads the URLs the server put in the page", () => {
    expect(inlineRuntime(doc(JSON.stringify({ apiUrl: "https://api.x", edgeUrl: "https://edge.x", webUrl: null, androidApkUrl: null }))))
      .toMatchObject({ apiUrl: "https://api.x", edgeUrl: "https://edge.x" });
  });
  it("falls back (null) without the tag, with bad JSON or without an API URL", () => {
    expect(inlineRuntime(doc(null))).toBeNull();
    expect(inlineRuntime(doc("{nope"))).toBeNull();
    expect(inlineRuntime(doc(JSON.stringify({ edgeUrl: "https://edge.x" })))).toBeNull();
    expect(inlineRuntime(undefined)).toBeNull();
  });
});

describe("sameOriginRuntime (sf3-proxy)", () => {
  const rt = { apiUrl: "https://api.tavix.dev", edgeUrl: "https://edge.tavix.dev", androidApkUrl: null, webUrl: "https://tavix.dev", sameOriginHosts: ["tavix.dev", "app.tavix.dev"] };
  const at = (u: string) => { const x = new URL(u); return { protocol: x.protocol, hostname: x.hostname, origin: x.origin }; };
  it("a listed website host talks to its own /_api and /_edge; cookies keep the API's origin", () => {
    expect(sameOriginRuntime(rt, at("https://app.tavix.dev/app/c/1"))).toMatchObject({ apiUrl: "https://app.tavix.dev/_api", edgeUrl: "https://app.tavix.dev/_edge", directApiUrl: "https://api.tavix.dev" });
  });
  it("any other host, the installed apps' schemes and an empty list keep the absolute hosts", () => {
    expect(sameOriginRuntime(rt, at("https://admin.tavix.dev/"))).toBe(rt);
    expect(sameOriginRuntime(rt, { protocol: "tauri:", hostname: "localhost", origin: "tauri://localhost" })).toBe(rt);
    expect(sameOriginRuntime(rt, undefined)).toBe(rt);
    expect(sameOriginRuntime({ ...rt, sameOriginHosts: [] }, at("https://tavix.dev/app"))).toEqual({ ...rt, sameOriginHosts: [] });
  });
});
