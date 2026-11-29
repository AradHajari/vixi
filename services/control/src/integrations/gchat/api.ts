// Minimal Google Chat API client for the Chat app (injectable fetch): app authentication with the service account
// (JWT bearer grant, scope chat.bot, cached), messages (thread replies, private messages) and space members.
import { importPKCS8, SignJWT } from "jose";

export const CHAT_API = "https://chat.googleapis.com/v1";
export const CHAT_SCOPE = "https://www.googleapis.com/auth/chat.bot";
export const SPACE_RE = /^spaces\/[A-Za-z0-9_-]{1,120}$/;
export const USER_RE = /^users\/[A-Za-z0-9_@.-]{1,120}$/;

export interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }
export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null;
  try {
    const txt = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const j = JSON.parse(txt) as ServiceAccount;
    return j.client_email && j.private_key ? j : null;
  } catch { return null; }
}

export class GChatApiError extends Error {
  constructor(readonly status: number, readonly what: string) { super(`Google Chat ${what}: ${status}`); }
}

export interface ChatUserRef { name: string; displayName?: string; email?: string; type?: "HUMAN" | "BOT"; domainId?: string }
export interface ChatSpace { name: string; type?: "ROOM" | "DM"; spaceType?: "SPACE" | "GROUP_CHAT" | "DIRECT_MESSAGE"; singleUserBotDm?: boolean; externalUserAllowed?: boolean; displayName?: string }
export interface ChatEvent {
  type: "MESSAGE" | "ADDED_TO_SPACE" | "REMOVED_FROM_SPACE" | "CARD_CLICKED" | string;
  eventTime?: string; space?: ChatSpace; user?: ChatUserRef;
  message?: { name?: string; text?: string; argumentText?: string; thread?: { name?: string }; sender?: ChatUserRef };
  action?: { actionMethodName?: string; parameters?: Array<{ key: string; value: string }> };
  common?: { invokedFunction?: string; parameters?: Record<string, string> };
}

export class GChatApi {
  private token: { value: string; exp: number } | null = null;
  constructor(private o: { sa: ServiceAccount; fetch: typeof fetch; now: () => number }) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.exp - 60_000 > this.o.now()) return this.token.value;
    const aud = this.o.sa.token_uri ?? "https://oauth2.googleapis.com/token";
    const iat = Math.floor(this.o.now() / 1000);
    const assertion = await new SignJWT({ scope: CHAT_SCOPE }).setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.o.sa.client_email).setAudience(aud).setIssuedAt(iat).setExpirationTime(iat + 3600)
      .sign(await importPKCS8(this.o.sa.private_key, "RS256"));
    const res = await this.o.fetch(aud, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString() });
    if (!res.ok) throw new GChatApiError(res.status, "token");
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new GChatApiError(500, "token");
    this.token = { value: j.access_token, exp: this.o.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.o.fetch(`${CHAT_API}/${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${await this.accessToken()}`, accept: "application/json", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!res.ok) throw new GChatApiError(res.status, path.split("?")[0]!.split("/").slice(0, 3).join("/"));
    return (await res.json()) as T;
  }

  /** Posts a message; `thread` replies in that thread; `privateTo` shows it to one user only (app auth). */
  createMessage(space: string, msg: Record<string, unknown>, o: { thread?: string | null; privateTo?: string | null } = {}) {
    if (!SPACE_RE.test(space)) throw new GChatApiError(400, "bad_space");
    const q = o.thread ? "?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" : "";
    return this.call<{ name?: string; thread?: { name?: string } }>(`${space}/messages${q}`, { method: "POST", body: {
      ...msg, ...(o.thread ? { thread: { name: o.thread } } : {}), ...(o.privateTo ? { privateMessageViewer: { name: o.privateTo } } : {}),
    } });
  }

  async members(space: string): Promise<Array<{ member?: ChatUserRef; state?: string }>> {
    if (!SPACE_RE.test(space)) throw new GChatApiError(400, "bad_space");
    const out: Array<{ member?: ChatUserRef; state?: string }> = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ pageSize: "1000", ...(token ? { pageToken: token } : {}) });
      const r = await this.call<{ memberships?: Array<{ member?: ChatUserRef; state?: string }>; nextPageToken?: string }>(`${space}/members?${q}`);
      out.push(...(r.memberships ?? []));
      token = r.nextPageToken || undefined;
      if (!token) break;
    }
    return out;
  }
}
