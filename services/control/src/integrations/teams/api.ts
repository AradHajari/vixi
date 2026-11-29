// Minimal Bot Connector client for the Teams app (injectable fetch): an app token by client credentials (cached), send /
// reply activities, open a 1:1 conversation (proactive messages) and read conversation / team rosters.
export const BOT_SCOPE = "https://api.botframework.com/.default";
export const tokenUrl = (tenant?: string | null) => `https://login.microsoftonline.com/${tenant || "botframework.com"}/oauth2/v2.0/token`;

/** Bot Connector service URLs Teams uses; anything else is refused before we send it a bearer token. */
export function trustedServiceUrl(u: string | null | undefined): u is string {
  if (!u) return false;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && [".trafficmanager.net", ".botframework.com", ".teams.microsoft.com", ".teams.microsoft.us"].some((s) => url.hostname.endsWith(s));
  } catch { return false; }
}

export class TeamsApiError extends Error {
  constructor(readonly status: number, readonly what: string) { super(`Teams ${what}: ${status}`); }
}

export interface TeamsAccount { id: string; name?: string; aadObjectId?: string; objectId?: string; email?: string; userPrincipalName?: string; tenantId?: string; userRole?: string }
export interface Activity {
  type: string; id?: string; name?: string; timestamp?: string; serviceUrl?: string; channelId?: string; text?: string; textFormat?: string;
  from?: TeamsAccount; recipient?: TeamsAccount; replyToId?: string; action?: string;
  conversation?: { id: string; conversationType?: "personal" | "groupChat" | "channel"; tenantId?: string; isGroup?: boolean };
  channelData?: { tenant?: { id?: string }; team?: { id?: string; name?: string; aadGroupId?: string }; channel?: { id?: string } };
  entities?: Array<Record<string, unknown>>; attachments?: Array<Record<string, unknown>>; value?: unknown;
  membersAdded?: TeamsAccount[]; membersRemoved?: TeamsAccount[];
}

export class TeamsApi {
  private token: { value: string; exp: number } | null = null;
  constructor(private o: { appId: string; password: string; tenantId?: string | null; fetch: typeof fetch; now: () => number }) {}
  get appId() { return this.o.appId; }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.exp - 60_000 > this.o.now()) return this.token.value;
    const res = await this.o.fetch(tokenUrl(this.o.tenantId), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.o.appId, client_secret: this.o.password, scope: BOT_SCOPE }).toString(),
    });
    if (!res.ok) throw new TeamsApiError(res.status, "token");
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new TeamsApiError(500, "token");
    this.token = { value: j.access_token, exp: this.o.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  async call<T = Record<string, unknown>>(serviceUrl: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    if (!trustedServiceUrl(serviceUrl)) throw new TeamsApiError(400, "untrusted_service_url");
    const res = await this.o.fetch(`${serviceUrl.replace(/\/$/, "")}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${await this.accessToken()}`, accept: "application/json", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!res.ok) throw new TeamsApiError(res.status, path.split("/").slice(0, 4).join("/"));
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  send(serviceUrl: string, conversationId: string, activity: Record<string, unknown>) {
    return this.call<{ id?: string }>(serviceUrl, `/v3/conversations/${encodeURIComponent(conversationId)}/activities`, { method: "POST", body: { type: "message", ...activity } });
  }
  reply(serviceUrl: string, conversationId: string, replyToId: string, activity: Record<string, unknown>) {
    return this.call<{ id?: string }>(serviceUrl, `/v3/conversations/${encodeURIComponent(conversationId)}/activities/${encodeURIComponent(replyToId)}`, { method: "POST", body: { type: "message", replyToId, ...activity } });
  }
  /** Opens (or returns) the bot's 1:1 conversation with a user (29:… id) in a tenant. */
  async openDm(serviceUrl: string, tenantId: string, userId: string): Promise<string> {
    const r = await this.call<{ id: string }>(serviceUrl, "/v3/conversations", { method: "POST", body: {
      isGroup: false, bot: { id: `28:${this.o.appId}` }, members: [{ id: userId }], tenantId, channelData: { tenant: { id: tenantId } },
    } });
    return r.id;
  }
  /** Everyone in a group chat, or (team id) the whole team. */
  async members(serviceUrl: string, conversationId: string): Promise<TeamsAccount[]> {
    const out: TeamsAccount[] = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ pageSize: "500", ...(token ? { continuationToken: token } : {}) });
      const r = await this.call<{ members?: TeamsAccount[]; continuationToken?: string }>(serviceUrl, `/v3/conversations/${encodeURIComponent(conversationId)}/pagedmembers?${q}`);
      out.push(...(r.members ?? []));
      token = r.continuationToken || undefined;
      if (!token) break;
    }
    return out;
  }
  member(serviceUrl: string, conversationId: string, userId: string) {
    return this.call<TeamsAccount>(serviceUrl, `/v3/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(userId)}`);
  }
}
