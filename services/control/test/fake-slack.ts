// Fake Slack Web API + response_url sink for the "Vixi AI for Work" app tests. Records every call.
import { json } from "./helpers";

export interface FakeSlackUser { id: string; email?: string; isBot?: boolean; stranger?: boolean }
export interface FakeSlackChannel { id: string; isPrivate?: boolean; isIm?: boolean; extShared?: boolean; members: string[] }

export class FakeSlack {
  users = new Map<string, FakeSlackUser>();
  channels = new Map<string, FakeSlackChannel>();
  calls: Array<{ method: string; params: Record<string, string>; auth: string }> = [];
  responses: Array<{ url: string; body: Record<string, unknown> }> = [];
  team = { id: "T1", name: "Acme" };
  botUserId = "UBOT";
  private ts = 1000;

  addUser(u: FakeSlackUser) { this.users.set(u.id, u); }
  addChannel(c: FakeSlackChannel) { this.channels.set(c.id, c); }
  posts(method = "chat.postMessage") { return this.calls.filter((c) => c.method === method); }
  reset() { this.calls = []; this.responses = []; }

  handler = async (url: string, init: RequestInit): Promise<Response> => {
    if (url.startsWith("https://hooks.slack.com/")) {
      this.responses.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("ok", { status: 200 });
    }
    const method = url.replace("https://slack.com/api/", "");
    const params = Object.fromEntries(new URLSearchParams(String(init.body ?? "")));
    const auth = String((init.headers as Record<string, string>)?.authorization ?? "");
    this.calls.push({ method, params, auth });
    const userOf = (u: FakeSlackUser) => ({ id: u.id, is_bot: !!u.isBot, is_stranger: !!u.stranger, deleted: false, profile: { email: u.email } });
    switch (method) {
      case "oauth.v2.access":
        if (params.code !== "good-code") return json(200, { ok: false, error: "invalid_code" });
        return json(200, { ok: true, access_token: "xoxb-test-token", token_type: "bot", scope: "app_mentions:read,chat:write,chat:write.customize", bot_user_id: this.botUserId, app_id: "A1", team: this.team, authed_user: { id: "UOLIVIA" } });
      case "users.info": {
        const u = this.users.get(params.user!);
        return u ? json(200, { ok: true, user: userOf(u) }) : json(200, { ok: false, error: "user_not_found" });
      }
      case "users.lookupByEmail": {
        const u = [...this.users.values()].find((x) => x.email === params.email);
        return u ? json(200, { ok: true, user: userOf(u) }) : json(200, { ok: false, error: "users_not_found" });
      }
      case "conversations.info": {
        const c = this.channels.get(params.channel!);
        if (!c) return json(200, { ok: false, error: "channel_not_found" });
        return json(200, { ok: true, channel: { id: c.id, is_private: !!c.isPrivate, is_im: !!c.isIm, is_ext_shared: !!c.extShared } });
      }
      case "conversations.members": {
        const c = this.channels.get(params.channel!);
        return c ? json(200, { ok: true, members: c.members }) : json(200, { ok: false, error: "channel_not_found" });
      }
      case "conversations.open": return json(200, { ok: true, channel: { id: `D${params.users}` } });
      case "chat.postMessage": return json(200, { ok: true, channel: params.channel, ts: `${++this.ts}.0001` });
      case "chat.postEphemeral": return json(200, { ok: true, message_ts: `${++this.ts}.0002` });
      case "views.publish": case "auth.revoke": return json(200, { ok: true });
      default: return json(200, { ok: false, error: "unknown_method" });
    }
  };
}
