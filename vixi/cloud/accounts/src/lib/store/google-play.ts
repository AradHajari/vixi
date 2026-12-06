import { importPKCS8, SignJWT } from "jose";

/**
 * The Google Play Developer API calls Vixi needs: read a subscription purchase
 * (`purchases.subscriptionsv2.get`) and acknowledge it (`purchases.subscriptions.acknowledge`).
 * Authenticates as the service account with the same JWT-bearer exchange as FCM
 * (src/lib/push-transports.ts), scope androidpublisher. Replaceable in tests.
 */

/** SubscriptionPurchaseV2 (the fields Vixi uses). */
export interface PlaySubscription {
  subscriptionState?: string;
  startTime?: string;
  latestOrderId?: string;
  linkedPurchaseToken?: string;
  acknowledgementState?: string;
  testPurchase?: object;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string; obfuscatedExternalProfileId?: string };
  lineItems?: {
    productId?: string;
    expiryTime?: string;
    latestSuccessfulOrderId?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
    offerPhase?: { freeTrial?: object; introductoryPrice?: object; basePrice?: object };
  }[];
}

export interface PlayApi {
  getSubscription(packageName: string, purchaseToken: string): Promise<PlaySubscription>;
  acknowledge(packageName: string, productId: string, purchaseToken: string): Promise<void>;
}

/** The Play API does not know the purchase token (never valid, or long expired). */
export class PlayPurchaseNotFound extends Error {}

export interface PlayServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";

export class GooglePlayClient implements PlayApi {
  private access: { value: string; until: number } | undefined;

  constructor(
    private readonly account: PlayServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.access && Date.now() < this.access.until) return this.access.value;
    const tokenUri = this.account.token_uri ?? "https://oauth2.googleapis.com/token";
    const key = await importPKCS8(this.account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.account.client_email)
      .setAudience(tokenUri)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    const res = await this.fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Play API auth ${res.status}`);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") throw new Error("Play API auth returned no token");
    const ttl = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.access = { value: body.access_token, until: Date.now() + (ttl - 120) * 1000 };
    return body.access_token;
  }

  private async call(method: "GET" | "POST", url: string): Promise<Response> {
    const res = await this.fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) this.access = undefined;
    return res;
  }

  async getSubscription(packageName: string, purchaseToken: string): Promise<PlaySubscription> {
    const res = await this.call("GET", `${BASE}/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`);
    if (res.status === 404 || res.status === 410) throw new PlayPurchaseNotFound(`Play API ${res.status}`);
    if (!res.ok) throw new Error(`Play API subscriptionsv2.get ${res.status}`);
    return (await res.json()) as PlaySubscription;
  }

  async acknowledge(packageName: string, productId: string, purchaseToken: string): Promise<void> {
    const url = `${BASE}/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
    const res = await this.call("POST", url);
    if (!res.ok) throw new Error(`Play API acknowledge ${res.status}`);
  }
}

let client: PlayApi | null | undefined;

/** The Play API client, or null when GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not set. */
export function getPlayApi(): PlayApi | null {
  if (client !== undefined) return client;
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();
  client = raw ? new GooglePlayClient(JSON.parse(raw) as PlayServiceAccount) : null;
  return client;
}

export function setPlayApiForTests(api: PlayApi | null | undefined): void {
  client = api;
}
