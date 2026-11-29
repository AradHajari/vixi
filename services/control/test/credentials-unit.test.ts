// Pure checks of the credential-request contract (no database): the instance's request shape and site-login helpers.
import { describe, expect, it } from "vitest";
import { CreateRequest, isSecretField, INSTANCE_REQUEST_TTL_MS, ONE_TIME_CODE_SCOPE, oneTimeCodeRequest, resetsCard, siteLoginRequest, siteLoginValues, SITE_LOGINS_SCOPE } from "../src/services/credentials";

const base = { service: "OpenAI API", fields: [{ name: "api_key", label: "API key", secret: true }], reason: "To call the API" };

describe("CreateRequest", () => {
  it("accepts a missing or empty scope (old images send \"\")", () => {
    expect(CreateRequest.parse(base).scope).toBe("");
    expect(CreateRequest.parse({ ...base, scope: "" }).scope).toBe("");
    expect(CreateRequest.parse({ ...base, scope: "  call the API " }).scope).toBe("call the API");
  });
  it("defaults kind to secret and accepts site_login without fields", () => {
    expect(CreateRequest.parse(base).kind).toBe("secret");
    const b = CreateRequest.parse({ service: "github.com", reason: "Save your login", kind: "site_login", origin: "https://github.com/login" });
    expect(b.kind).toBe("site_login");
    expect(b.fields).toBeUndefined();
  });
  it("accepts a one-time code request without fields", () => {
    const b = CreateRequest.parse({ service: "accounts.example.com", reason: "Enter the code", kind: "code" });
    expect(b.kind).toBe("code");
    expect(b.fields).toBeUndefined();
  });
  it("rejects an unknown kind", () => {
    expect(() => CreateRequest.parse({ ...base, kind: "card" })).toThrow();
  });
  it("instance requests live 15 minutes", () => {
    expect(INSTANCE_REQUEST_TTL_MS).toBe(15 * 60_000);
  });
});

describe("site login shape", () => {
  it("is decided by the server from the origin", () => {
    const r = siteLoginRequest("https://github.com/login?return_to=x");
    expect(r).toMatchObject({ origin: "https://github.com", service: "github.com", scope: SITE_LOGINS_SCOPE });
    expect(r.fields.map((f) => f.name)).toEqual(["username", "password"]);
    expect(r.fields.find((f) => f.name === "password")?.secret).toBe(true);
  });
  it("accepts a bare host and refuses a non-web origin", () => {
    expect(siteLoginRequest("the-internet.herokuapp.com").origin).toBe("https://the-internet.herokuapp.com");
    expect(() => siteLoginRequest("javascript:alert(1)")).toThrow();
  });
  it("adds the site back at fulfil time, first so the item is named <site> · <username>", () => {
    const fields = siteLoginRequest("https://accounts.example.com").fields;
    const out = siteLoginValues("https://accounts.example.com", fields, { username: "tom", password: "pw" });
    expect(out.fields.map((f) => f.name)).toEqual(["site", "username", "password"]);
    expect(out.values).toEqual({ site: "accounts.example.com", username: "tom", password: "pw" });
    // A card request that already has the site field keeps its own.
    expect(siteLoginValues("https://x.com", out.fields, out.values).fields).toHaveLength(3);
  });
});

describe("one-time code shape", () => {
  it("is decided by the server: one masked field and a scope the sheet's note can quote", () => {
    const r = oneTimeCodeRequest();
    expect(r.scope).toBe(ONE_TIME_CODE_SCOPE);
    expect(r.fields).toEqual([{ name: "code", label: "Verification code", secret: true }]);
    expect(resetsCard(r.scope)).toBe(false);
  });
});

describe("resetsCard", () => {
  it("a declined or cancelled single-credential card resets; a multi-item one keeps what is saved", () => {
    expect(resetsCard("connection:telegram")).toBe(true);
    expect(resetsCard("connection:site_logins")).toBe(false);
    expect(resetsCard("connection:custom_api")).toBe(false);
    expect(resetsCard("gmail")).toBe(false);
  });
});

describe("isSecretField", () => {
  it("shows the site and the username, masks the password", () => {
    expect(isSecretField({ name: "site", label: "Website", secret: false })).toBe(false);
    expect(isSecretField({ name: "username", label: "Username or email", secret: false })).toBe(false);
    expect(isSecretField({ name: "password", label: "Password", secret: false })).toBe(true);
    expect(isSecretField({ name: "site", label: "Website", secret: true })).toBe(true); // the agent can still ask for a secret one
  });
});
