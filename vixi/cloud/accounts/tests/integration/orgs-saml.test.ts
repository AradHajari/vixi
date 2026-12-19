import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { eq } from "drizzle-orm";
import * as saml from "samlify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { auditEvent } from "@/db/schema/app";
import { member, ssoProvider, user } from "@/db/schema/auth";
import { BASE, Browser, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

/**
 * SAML single sign-on end to end through the real handler: a samlify identity provider (keys made
 * for this run) answers Vixi's AuthnRequest with a signed assertion posted to the ACS endpoint.
 */

const IDP_ENTITY = "https://idp.saml-test.example/metadata";
const IDP_SSO_URL = "https://idp.saml-test.example/sso";
const PROVIDER = "acme-saml";

interface KeyPair {
  key: string;
  cert: string;
}

let dir: string;
let idpKeys: KeyPair;
let h: Harness;

/** A throwaway signing key and self-signed certificate (made per run; nothing is committed). */
function keyPair(cn: string): KeyPair {
  const base = join(dir, cn.replace(/\W+/g, "-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${cn}`, "-keyout", `${base}.key`, "-out", `${base}.crt`], {
    stdio: "ignore",
  });
  return { key: readFileSync(`${base}.key`, "utf8"), cert: readFileSync(`${base}.crt`, "utf8") };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vixi-saml-"));
  idpKeys = keyPair("Vixi SAML test IdP");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});

async function teamWithSamlProvider(): Promise<{ owner: Browser; orgId: string }> {
  const { browser: owner } = await signUpVerified(h, "owner@acme.test", "Olivia Owner");
  const created = await owner.fetch("/api/auth/organization/create", { json: { name: "Acme", slug: "acme" } });
  const orgId = ((await created.json()) as { id: string }).id;
  const spEntity = `${BASE}/api/auth/sso/saml2/sp/metadata?providerId=${PROVIDER}`;
  const res = await owner.fetch("/api/auth/sso/register", {
    json: {
      providerId: PROVIDER,
      organizationId: orgId,
      domain: "acme.test",
      issuer: IDP_ENTITY,
      samlConfig: {
        entryPoint: IDP_SSO_URL,
        cert: idpKeys.cert,
        callbackUrl: `${BASE}/api/auth/sso/saml2/sp/acs/${PROVIDER}`,
        audience: spEntity,
        idpMetadata: { entityID: IDP_ENTITY, cert: idpKeys.cert },
        spMetadata: { entityID: spEntity },
        wantAssertionsSigned: true,
      },
    },
  });
  expect(res.status).toBe(200);
  // Domain proof is covered over real DNS in orgs.test.ts; mark it here.
  await getDb().update(ssoProvider).set({ domainVerified: true }).where(eq(ssoProvider.providerId, PROVIDER));
  return { owner, orgId };
}

/** The IdP's answer to an AuthnRequest (redirect binding) for `email`. */
async function idpResponse(owner: Browser, authnUrl: string, email: string, signer: KeyPair = idpKeys): Promise<{ SAMLResponse: string; RelayState: string }> {
  const url = new URL(authnUrl);
  const request = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest") ?? "", "base64")).toString("utf8");
  const requestId = /\sID="([^"]+)"/.exec(request)?.[1];
  if (!requestId) throw new Error(`no AuthnRequest ID in ${request.slice(0, 200)}`);
  const spMetadata = await (await owner.fetch(`/api/auth/sso/saml2/sp/metadata?providerId=${PROVIDER}`)).text();
  const sp = saml.ServiceProvider({ metadata: spMetadata });
  const idp = saml.IdentityProvider({
    entityID: IDP_ENTITY,
    privateKey: signer.key,
    signingCert: signer.cert,
    isAssertionEncrypted: false,
    singleSignOnService: [{ Binding: saml.Constants.namespace.binding.redirect, Location: IDP_SSO_URL }],
  });
  const out = await idp.createLoginResponse(sp, { extract: { request: { id: requestId } } }, "post", { email });
  return { SAMLResponse: out.context, RelayState: url.searchParams.get("RelayState") ?? "" };
}

describe("single sign-on (SAML)", () => {
  it("SP-initiated sign-in joins the organization and is audited", async () => {
    const { owner, orgId } = await teamWithSamlProvider();
    const browser = new Browser();
    const start = await browser.fetch("/api/auth/sign-in/sso", { json: { email: "dana@acme.test", callbackURL: "/org" } });
    expect(start.status).toBe(200);
    const { url } = (await start.json()) as { url: string };
    expect(url.startsWith(IDP_SSO_URL)).toBe(true);

    const form = await idpResponse(owner, url, "dana@acme.test");
    const acs = await browser.fetch(`/api/auth/sso/saml2/sp/acs/${PROVIDER}`, { form });
    expect(acs.status).toBe(302);
    expect(new URL(acs.headers.get("location") as string, BASE).pathname).toBe("/org");

    const session = (await (await browser.fetch("/api/auth/get-session")).json()) as { user: { id: string; email: string; emailVerified: boolean } };
    expect(session.user).toMatchObject({ email: "dana@acme.test", emailVerified: true });
    const m = (await getDb().select().from(member).where(eq(member.userId, session.user.id)))[0];
    expect(m).toMatchObject({ organizationId: orgId, role: "member" });
    const actions = (await getDb().select().from(auditEvent).where(eq(auditEvent.orgId, orgId))).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["sso.provider_registered", "member.joined", "auth.sign_in"]));
  });

  it("an assertion signed by another key is refused", async () => {
    const { owner } = await teamWithSamlProvider();
    const browser = new Browser();
    const start = await browser.fetch("/api/auth/sign-in/sso", { json: { email: "eve@acme.test", callbackURL: "/org" } });
    const { url } = (await start.json()) as { url: string };
    const form = await idpResponse(owner, url, "eve@acme.test", keyPair("Not the IdP"));
    const acs = await browser.fetch(`/api/auth/sso/saml2/sp/acs/${PROVIDER}`, { form });
    // Whatever the error page, it is not a signed-in landing.
    expect(acs.headers.get("location") ?? "").not.toBe("/org");
    expect(await (await browser.fetch("/api/auth/get-session")).json()).toBeNull();
    expect((await getDb().select().from(user).where(eq(user.email, "eve@acme.test"))).length).toBe(0);
  });
});
