import { describe, expect, it, vi } from "vitest";
import { discoverServer, parseServerAddress, restoreServerChoice, ServerError, validateDiscovery } from "./server";
import { scopedStore, serverScope } from "./server-scope";
import type { SecretStore } from "./keys";
import { TOKENS_KEY } from "./types";

const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as ServerError).code; } return "ok"; };
const doc = (o: Record<string, unknown> = {}) => ({
  service: "vixi", edition: "self-hosted", version: "0.1.0", registrationMode: "single-user", needsSetup: false,
  apiUrl: "https://vixi.example.com", edgeUrl: "wss://vixi.example.com", webUrl: "https://vixi.example.com", ...o,
});
const ORIGIN = "https://vixi.example.com";

describe("parseServerAddress", () => {
  it("reads what people type as an origin", () => {
    expect(parseServerAddress(" Vixi.Example.com ").origin).toBe(ORIGIN);
    expect(parseServerAddress("https://vixi.example.com:443/app").origin).toBe(ORIGIN);
    expect(parseServerAddress("vixi.example.com:8443").origin).toBe("https://vixi.example.com:8443");
    expect(parseServerAddress("localhost:8080")).toEqual({ origin: "http://localhost:8080", host: "localhost:8080", insecure: true });
    expect(parseServerAddress("192.168.1.20:8080").origin).toBe("http://192.168.1.20:8080");
    expect(parseServerAddress("https://192.168.1.20").insecure).toBe(false);
  });

  it("allows plain http only on this device and private network addresses", () => {
    for (const ok of ["http://localhost:8080", "http://vixi.localhost", "http://127.0.0.1:1", "http://[::1]:8080", "http://10.1.2.3", "http://172.16.0.1", "http://172.31.9.9", "http://192.168.0.2", "http://[fd12:3456::1]", "http://[fe80::1]"]) {
      expect(code(() => parseServerAddress(ok)), ok).toBe("ok");
    }
    for (const bad of ["http://vixi.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://172.15.0.1", "http://11.0.0.1", "http://192.169.0.1", "http://169.254.169.254", "http://localhost.evil.example", "http://10.0.0.1.evil.example", "http://vixi.local", "http://[fc::1]", "http://[2001:db8::1]", "http://[::ffff:10.0.0.1]"]) {
      expect(["insecure", "invalid"], bad).toContain(code(() => parseServerAddress(bad)));
    }
  });

  it("refuses anything that is not plainly a server address", () => {
    expect(code(() => parseServerAddress("  "))).toBe("empty");
    for (const bad of ["ftp://x.example", "javascript:alert(1)", "https://", "https://user:pw@x.example", "https://good.example@evil.example", "https://x.example?next=1", "https://x.example#a", "https://x.example\\@evil.example", "https://x..example", "https://exаmple.com" /* Cyrillic a */, "https://x.example:99999", "https://x.example:0", "http://2130706433", "http://0x7f.1", "http://127.1", "http://010.0.0.1", "https://1.2.3.256", "wss://x.example", "https://-x.example", "x y", `https://${"a".repeat(300)}.example`]) {
      expect(code(() => parseServerAddress(bad)), bad).toBe("invalid");
    }
  });

  it("sends Vixi Cloud's own addresses back to Vixi Cloud", () => {
    for (const s of ["tavix.dev", "https://API.tavix.dev"]) expect(code(() => parseServerAddress(s))).toBe("official");
    expect(code(() => parseServerAddress("tavix.dev.evil.example"))).toBe("ok");
  });
});

describe("validateDiscovery", () => {
  it("accepts one host and its subdomains without asking again", () => {
    const s = validateDiscovery(doc({ apiUrl: "https://api.vixi.example.com/", edgeUrl: "wss://edge.vixi.example.com/live/" }), ORIGIN);
    expect(s).toMatchObject({ origin: ORIGIN, apiUrl: "https://api.vixi.example.com", edgeUrl: "https://edge.vixi.example.com/live", webUrl: ORIGIN, otherHosts: [], insecure: false, edition: "self-hosted" });
  });

  it("lists every other host, including look-alikes and parents", () => {
    const other = (u: string) => validateDiscovery(doc({ apiUrl: u }), ORIGIN).otherHosts;
    expect(other("https://api.other.example:8443")).toEqual(["api.other.example:8443"]);
    expect(other("https://evilvixi.example.com")).toEqual(["evilvixi.example.com"]);
    expect(other("https://vixi.example.com.evil.example")).toEqual(["vixi.example.com.evil.example"]);
    expect(other("https://example.com")).toEqual(["example.com"]);
    expect(validateDiscovery(doc({ apiUrl: "https://b.10.0.0.1x.example", edgeUrl: "wss://10.0.0.2", webUrl: "https://10.0.0.1" }), "https://10.0.0.1").otherHosts).toEqual(["b.10.0.0.1x.example", "10.0.0.2"]);
  });

  it("refuses a document that is not Vixi's or has bad endpoints", () => {
    for (const bad of [null, [], "x", {}, doc({ service: "other" }), doc({ edition: "pro" }), doc({ edition: undefined })]) expect(code(() => validateDiscovery(bad, ORIGIN))).toBe("notVixi");
    for (const bad of [undefined, 3, "", "vixi.example.com", "ftp://vixi.example.com", "wss://vixi.example.com", "javascript:alert(1)", "https://u:p@vixi.example.com", "https://vixi.example.com/?x=1", "https://vixi.example.com/../x", "https://vixi.example.com/%2e%2e"]) {
      expect(code(() => validateDiscovery(doc({ apiUrl: bad }), ORIGIN)), String(bad)).toBe("badEndpoints");
    }
    expect(code(() => validateDiscovery(doc({ webUrl: "wss://vixi.example.com" }), ORIGIN))).toBe("badEndpoints");
    expect(code(() => validateDiscovery(doc({ edgeUrl: "file:///etc/passwd" }), ORIGIN))).toBe("badEndpoints");
  });

  it("never downgrades, crosses into another network or touches Vixi Cloud", () => {
    const api = (u: string, origin: string) => code(() => validateDiscovery(doc({ apiUrl: u, edgeUrl: origin.replace(/^http/, "ws"), webUrl: origin }), origin));
    expect(api("http://vixi.example.com", ORIGIN)).toBe("badEndpoints");
    expect(api("http://192.168.1.2", "https://192.168.1.2")).toBe("badEndpoints");
    expect(api("http://vixi.example.com", "http://192.168.1.2")).toBe("badEndpoints");
    expect(api("https://localhost:1", ORIGIN)).toBe("badEndpoints");
    expect(api("https://192.168.1.1", ORIGIN)).toBe("badEndpoints");
    expect(api("http://localhost:8080", "http://192.168.1.2:8080")).toBe("badEndpoints");
    expect(api("https://api.tavix.dev", ORIGIN)).toBe("badEndpoints");
    expect(validateDiscovery(doc({ apiUrl: "http://localhost:8080", edgeUrl: "ws://localhost:8080", webUrl: "http://localhost:8080" }), "http://localhost:8080"))
      .toMatchObject({ insecure: true, edgeUrl: "http://localhost:8080", otherHosts: [] });
  });
});

describe("discoverServer", () => {
  const reply = (body: unknown, init: ResponseInit = {}) => vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init)) as unknown as typeof fetch;
  const fails = async (f: typeof fetch) => discoverServer(ORIGIN, f).then(() => "ok", (e: ServerError) => e.code);

  it("asks without credentials and follows no redirect", async () => {
    const f = reply(doc());
    expect((await discoverServer(ORIGIN, f)).apiUrl).toBe(ORIGIN);
    expect(vi.mocked(f).mock.calls[0]![0]).toBe(`${ORIGIN}/.well-known/vixi.json`);
    expect(vi.mocked(f).mock.calls[0]![1]).toMatchObject({ redirect: "manual", credentials: "omit" });
    expect(await fails(reply("", { status: 302, headers: { location: "https://evil.example" } }))).toBe("redirected");
    // React Native has followed it already: the address it ended on gives it away.
    const followed = new Response(JSON.stringify(doc()));
    Object.defineProperty(followed, "url", { value: "https://evil.example/.well-known/vixi.json" });
    expect(await fails((async () => followed) as unknown as typeof fetch)).toBe("redirected");
  });

  it("names what went wrong", async () => {
    expect(await fails((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch)).toBe("unreachable");
    expect(await fails(reply("<html>"))).toBe("notVixi");
    expect(await fails(reply(" ".repeat(20_000)))).toBe("notVixi");
    expect(await fails(reply("no", { status: 404 }))).toBe("notVixi");
    expect(await fails(reply("no", { status: 502 }))).toBe("unreachable");
  });
});

describe("what is stored", () => {
  const a = { origin: ORIGIN, apiUrl: ORIGIN, edgeUrl: ORIGIN, webUrl: ORIGIN };
  const memory = (): SecretStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), delete: async (k) => void data.delete(k) };
  };

  it("checks a saved choice with the same rules", () => {
    expect(restoreServerChoice(JSON.stringify(a))).toEqual(a);
    expect(restoreServerChoice({ ...a, apiUrl: "http://vixi.example.com" })).toBeNull();
    expect(restoreServerChoice({ ...a, origin: "http://vixi.example.com" })).toBeNull();
    for (const bad of [null, "", "{", "[]", {}]) expect(restoreServerChoice(bad)).toBeNull();
  });

  it("keeps every server's tokens and device key apart, and Vixi Cloud's where they were", async () => {
    const raw = memory();
    const cloud = scopedStore(raw, null), one = scopedStore(raw, a), two = scopedStore(raw, { ...a, origin: "https://two.example", apiUrl: "https://two.example" });
    await cloud.set(TOKENS_KEY, "cloud");
    expect(raw.data.get(TOKENS_KEY)).toBe("cloud");
    expect(await one.get(TOKENS_KEY)).toBeNull();
    await one.set(TOKENS_KEY, "one");
    expect(await two.get(TOKENS_KEY)).toBeNull();
    expect(await cloud.get(TOKENS_KEY)).toBe("cloud");
    await one.delete(TOKENS_KEY); // signing out of one server leaves the others alone
    expect(await cloud.get(TOKENS_KEY)).toBe("cloud");
  });

  it("gives changed endpoints an empty scope, so old tokens never reach them", () => {
    expect(serverScope(null)).toBe("");
    expect(serverScope({ ...a, apiUrl: "https://moved.example" })).not.toBe(serverScope(a));
    expect(serverScope({ ...a, edgeUrl: "https://moved.example" })).not.toBe(serverScope(a));
    expect(serverScope(a) + TOKENS_KEY).toMatch(/^[A-Za-z0-9._-]{1,100}$/); // SecureStore's key alphabet
  });
});
