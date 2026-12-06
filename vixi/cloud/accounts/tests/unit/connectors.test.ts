import { afterEach, describe, expect, it } from "vitest";
import { CONNECTORS, connectorDef, modelSchema, offeredConnectors, rankTools, toolDef } from "@/lib/connectors/catalog";
import { setConnectorFetchForTests, toolContext } from "@/lib/connectors/http";
import { appReturnLink, donePath } from "@/lib/connectors/oauth";
import { connectorAllowed, disabledTools, toolAllowed, type PolicyBody } from "@/lib/connectors/policy";
import { credentials, oauthApp, redirectUri, TokenEndpointError } from "@/lib/connectors/providers";
import { argumentProblems, scopesCover } from "@/lib/connectors/service";
import { rfc822 } from "@/lib/connectors/tools/google";
import { graphTime } from "@/lib/connectors/tools/microsoft";
import { dropboxArg } from "@/lib/connectors/tools/more";
import { paragraphs } from "@/lib/connectors/tools/work";
import { ConnectorError, ProviderAuthError } from "@/lib/connectors/types";

const ENV_KEYS = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CONNECTOR_GOOGLE_CLIENT_ID", "CONNECTOR_GOOGLE_CLIENT_SECRET", "CONNECTOR_SLACK_CLIENT_ID", "CONNECTOR_SLACK_CLIENT_SECRET", "CONNECTORS_MOCK_URL"];

afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  setConnectorFetchForTests(undefined);
});

describe("catalog", () => {
  it("offers the first-wave and second-wave apps with unique, connector-prefixed tool slugs", () => {
    const slugs = CONNECTORS.map((c) => c.slug);
    for (const s of ["gmail", "googlecalendar", "googledrive", "outlook", "one_drive", "github", "notion", "slack", "linear", "dropbox", "todoist", "spotify"]) {
      expect(slugs).toContain(s);
    }
    const tools = CONNECTORS.flatMap((c) => c.tools.map((t) => ({ c, t })));
    expect(new Set(tools.map((x) => x.t.slug)).size).toBe(tools.length);
    for (const { c, t } of tools) {
      expect(t.slug.startsWith(`${c.slug.toUpperCase()}_`)).toBe(true);
      expect(t.input.type).toBe("object");
      for (const r of t.input.required ?? []) expect(t.input.properties).toHaveProperty(r);
      expect(oauthApp(c.provider) ?? c.provider === "mock").toBeTruthy();
    }
  });

  it("offers an app only when its OAuth client is configured; Google falls back to the sign-in client", () => {
    expect(offeredConnectors()).toEqual([]);
    expect(credentials("google")).toBeUndefined();
    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-secret";
    expect(credentials("google")).toEqual({ clientId: "g-id", clientSecret: "g-secret" });
    process.env.CONNECTOR_GOOGLE_CLIENT_ID = "c-id";
    process.env.CONNECTOR_GOOGLE_CLIENT_SECRET = "c-secret";
    expect(credentials("google")?.clientId).toBe("c-id");
    expect(offeredConnectors().map((c) => c.slug)).toEqual(["gmail", "googlecalendar", "googledrive", "googletasks", "googleclassroom"]);
    process.env.CONNECTOR_SLACK_CLIENT_ID = "only-id";
    expect(credentials("slack")).toBeUndefined();
    expect(oauthApp("mock")).toBeUndefined();
    process.env.CONNECTORS_MOCK_URL = "http://mock.test:9400";
    expect(offeredConnectors().map((c) => c.slug)).toContain("mockapp");
  });

  it("adds the account-choice argument to every model-facing schema", () => {
    const send = toolDef("GMAIL_SEND_EMAIL");
    expect(send?.connector.slug).toBe("gmail");
    if (!send) throw new Error("GMAIL_SEND_EMAIL is missing");
    const schema = modelSchema(send.tool);
    expect(schema.properties).toHaveProperty("connector_alias");
    expect(schema.required).not.toContain("connector_alias");
  });

  it("ranks tools by what the user wants done", () => {
    const apps = ["gmail", "googlecalendar", "github"].flatMap((s) => connectorDef(s) ?? []);
    expect(apps).toHaveLength(3);
    expect(rankTools("send an email to bob", apps)[0]?.tool.slug).toBe("GMAIL_SEND_EMAIL");
    expect(rankTools("what's on my calendar tomorrow", apps)[0]?.connector.slug).toBe("googlecalendar");
    expect(rankTools("create a new issue in the repo", apps)[0]?.tool.slug).toBe("GITHUB_CREATE_ISSUE");
  });

  it("uses one redirect URI on the accounts origin", () => {
    expect(redirectUri()).toBe("https://app.vixi.test/api/connectors/oauth/callback");
  });
});

describe("arguments", () => {
  it("reports missing and mistyped arguments", () => {
    const schema = { properties: { text: { type: "string" }, n: { type: "integer" }, mode: { type: "string", enum: ["a", "b"] } }, required: ["text"] } as never;
    expect(argumentProblems(schema, { text: "x", n: 3, mode: "a" })).toEqual([]);
    expect(argumentProblems(schema, { n: 1.5, mode: "c" })).toEqual(["text is required", "n must be an integer", "mode must be one of a, b"]);
  });

  it("builds a mail message whose headers cannot be injected", () => {
    const raw = rfc822({ to: ["a@x.test\r\nBcc: evil@x.test"], subject: "Hi\r\nBcc: evil@x.test", body: "hello" });
    const text = Buffer.from(raw, "base64url").toString("utf8");
    const headers = text.split("\r\n\r\n")[0] ?? "";
    expect(headers.split("\r\n").filter((l) => l.startsWith("Bcc:"))).toEqual([]);
    expect(rfc822({ to: ["a@x.test"], subject: "Grüße", body: "x" })).toBeTruthy();
    expect(Buffer.from(rfc822({ to: ["a@x.test"], subject: "Grüße", body: "x" }), "base64url").toString()).toContain("=?UTF-8?B?");
  });

  it("converts times for Microsoft Graph", () => {
    expect(graphTime("2026-12-07", "Europe/Berlin")).toEqual({ dateTime: "2026-12-07T00:00:00", timeZone: "Europe/Berlin" });
    expect(graphTime("2026-12-07T10:00:00+02:00", undefined)).toEqual({ dateTime: "2026-12-07T08:00:00", timeZone: "UTC" });
    expect(graphTime("2026-12-07T10:00:00", "America/New_York")).toEqual({ dateTime: "2026-12-07T10:00:00", timeZone: "America/New_York" });
  });

  it("escapes Dropbox-API-Arg to ASCII and splits Notion paragraphs", () => {
    expect(dropboxArg({ path: "/Grüße" })).toBe('{"path":"/Gr\\u00fc\\u00dfe"}');
    expect(paragraphs("one\n\ntwo")).toHaveLength(2);
  });
});

describe("provider calls", () => {
  it("never sends an app's token to another origin", async () => {
    const seen: string[] = [];
    setConnectorFetchForTests(async (url) => {
      seen.push(String(url));
      return new Response("{}", { status: 200 });
    });
    const ctx = toolContext("tok", ["https://api.example.test"], "Example");
    await expect(ctx.json("https://evil.test/steal")).rejects.toBeInstanceOf(ConnectorError);
    await ctx.json("https://api.example.test/ok");
    expect(seen).toEqual(["https://api.example.test/ok"]);
  });

  it("maps provider failures", async () => {
    let status = 401;
    setConnectorFetchForTests(async () => new Response("nope", { status, headers: { "retry-after": "7" } }));
    const ctx = toolContext("tok", ["https://api.example.test"], "Example");
    await expect(ctx.json("https://api.example.test/x")).rejects.toBeInstanceOf(ProviderAuthError);
    status = 429;
    await expect(ctx.json("https://api.example.test/x")).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    status = 500;
    await expect(ctx.json("https://api.example.test/x")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("treats only a dead grant as needing a reconnect", () => {
    expect(new TokenEndpointError("invalid_grant", "").grantRevoked).toBe(true);
    expect(new TokenEndpointError("invalid_client", "").grantRevoked).toBe(false);
    expect(new TokenEndpointError("temporarily_unavailable", "").grantRevoked).toBe(false);
  });

  it("gives each failure the status and flat body the agent expects", () => {
    const e = new ConnectorError("CONNECTION_REQUIRED", "Connect it.", { connector: "gmail", connectUrl: "https://x" });
    expect(e.status).toBe(409);
    expect(e.body()).toMatchObject({ code: "CONNECTION_REQUIRED", message: "Connect it.", connector: "gmail", connectUrl: "https://x" });
  });
});

describe("connector tokens", () => {
  it("accepts a granted scope that includes the one needed", () => {
    expect(scopesCover(["openid", "https://www.googleapis.com/auth/gmail.modify"], ["gmail.readonly"])).toBe(true);
    expect(scopesCover(["https://www.googleapis.com/auth/calendar.events"], ["calendar"])).toBe(false);
    expect(scopesCover(["Mail.ReadWrite", "Calendars.ReadWrite"], ["mail.read", "calendars.readwrite"])).toBe(true);
    expect(scopesCover(["https://graph.microsoft.com/Mail.Read"], ["mail.read"])).toBe(true);
    expect(scopesCover([], ["tasks"])).toBe(false);
  });
});

describe("rules", () => {
  it("allows, denies and disables tools", () => {
    const deny: PolicyBody = { mode: "deny", disabledConnectors: ["slack"], tools: { gmail: { disable: ["GMAIL_SEND_EMAIL"] } } };
    expect(connectorAllowed(deny, "slack")).toBe(false);
    expect(connectorAllowed(deny, "gmail")).toBe(true);
    expect(toolAllowed(deny, "gmail", "GMAIL_SEND_EMAIL")).toBe(false);
    expect(toolAllowed(deny, "gmail", "GMAIL_SEARCH_EMAILS")).toBe(true);
    expect(disabledTools(deny, "gmail")).toEqual(["GMAIL_SEND_EMAIL"]);
    const allow: PolicyBody = { mode: "allow", connectors: ["gmail"], tools: {} };
    expect(connectorAllowed(allow, "notion")).toBe(false);
    expect(connectorAllowed({ mode: "deny-all" }, "gmail")).toBe(false);
  });
});

describe("returning to the app", () => {
  it("builds the desktop deep link only for known targets and safe operation ids", () => {
    expect(appReturnLink("hermes-desktop", "op_1", true)).toBe("vixi://connections/done?op=op_1&status=success");
    expect(appReturnLink("hermes-desktop-dev", "op_1", false)).toBe("vixi-dev://connections/done?op=op_1&status=failed");
    expect(appReturnLink("portal", "op_1", true)).toBeUndefined();
    expect(appReturnLink("hermes-desktop", "a b<script>", true)).toBeUndefined();
    expect(donePath({ connector: "gmail", ok: true, returnTo: "https://evil.test", op: "x" })).toBe("/connections/done?app=gmail&status=connected&op=x");
  });
});
