// UX-CONN-7: the Telegram client helpers that need no database (the flows are covered in connections.test.ts).
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/context";
import { checkOwnBotToken, findOwnStart, managedLinks, managerInfo, resetManagerCache, suggestUsername, webhookSecret, webhookSecretOk } from "../src/services/telegram-manager";

const TOKEN = "7000000003:" + "O".repeat(35);
function fakeCtx(handler: (method: string, token: string, body: Record<string, unknown>) => unknown, env: Record<string, string> = {}) {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  const ctx = {
    env, log: { warn: () => undefined },
    fetch: (async (url: string, init: RequestInit) => {
      const [, token, method] = /bot([^/]+)\/(\w+)$/.exec(url)!;
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      calls.push({ method: method!, body });
      const out = handler(method!, token!, body);
      return new Response(JSON.stringify(out ?? { ok: false, description: "Unauthorized" }), { status: out ? 200 : 401 });
    }) as unknown as typeof fetch,
  } as unknown as Ctx;
  return { ctx, calls };
}

describe("telegram manager helpers", () => {
  it("webhook secret is derived from the token and compared in constant time", () => {
    expect(webhookSecret(TOKEN)).toHaveLength(48);
    expect(webhookSecretOk(TOKEN, webhookSecret(TOKEN))).toBe(true);
    expect(webhookSecretOk(TOKEN, "x")).toBe(false);
    expect(webhookSecretOk(TOKEN, undefined)).toBe(false);
  });
  it("suggested usernames follow Telegram's rules", () => {
    for (let i = 0; i < 20; i++) {
      const u = suggestUsername();
      expect(u).toMatch(/^vixi_[a-z2-7]{8}_bot$/);
      expect(u.length).toBeLessThanOrEqual(32);
    }
    expect(managedLinks("Mgr", "vixi_abcdefgh_bot", "c0de")).toEqual({ link: "https://t.me/newbot/Mgr/vixi_abcdefgh_bot?name=Vixi", claimLink: "https://t.me/Mgr?start=c0de" });
  });
  it("own token: shape, live getMe, webhook removed", async () => {
    const { ctx, calls } = fakeCtx((m, t) => (m === "getMe" && t === TOKEN ? { ok: true, result: { id: 7, username: "my_bot" } } : m === "deleteWebhook" ? { ok: true, result: true } : null));
    expect(await checkOwnBotToken(ctx, "123:abc")).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
    expect(await checkOwnBotToken(ctx, "7000000004:" + "X".repeat(35))).toMatchObject({ ok: false });
    expect(await checkOwnBotToken(ctx, ` ${TOKEN} `)).toEqual({ ok: true, username: "my_bot", id: 7 });
    expect(calls.map((c) => c.method)).toEqual(["getMe", "getMe", "deleteWebhook"]);
  });
  it("own start: finds the owner's /start <code>, ignores others, advances the offset", async () => {
    const { ctx, calls } = fakeCtx(() => ({ ok: true, result: [
      { update_id: 5, message: { message_id: 1, text: "/start other", from: { id: 1 }, chat: { id: 1 } } },
      { update_id: 6, message: { message_id: 2, text: "/start c0de", from: { id: 2, is_bot: true }, chat: { id: 2 } } },
      { update_id: 7, message: { message_id: 3, text: "/start c0de", from: { id: 42 }, chat: { id: 4200 } } },
    ] }));
    expect(await findOwnStart(ctx, TOKEN, "c0de", 3)).toEqual({ offset: 8, owner: { id: 42, chatId: 4200 } });
    expect(calls[0]!.body).toMatchObject({ offset: 3, timeout: 0, allowed_updates: ["message"] });
    const none = fakeCtx(() => ({ ok: true, result: [] }));
    expect(await findOwnStart(none.ctx, TOKEN, "c0de", 3)).toEqual({ offset: 3 });
  });
  it("manager: needs Bot Management Mode, else the own-bot flow is used", async () => {
    resetManagerCache();
    const off = fakeCtx(() => ({ ok: true, result: { id: 1, username: "Mgr", can_manage_bots: false } }), { TELEGRAM_MANAGER_BOT_TOKEN: TOKEN });
    expect(await managerInfo(off.ctx)).toBeNull();
    resetManagerCache();
    const on = fakeCtx(() => ({ ok: true, result: { id: 1, username: "Mgr", can_manage_bots: true } }), { TELEGRAM_MANAGER_BOT_TOKEN: TOKEN });
    expect(await managerInfo(on.ctx)).toEqual({ token: TOKEN, username: "Mgr" });
    await managerInfo(on.ctx);
    expect(on.calls).toHaveLength(1); // cached
    expect(await managerInfo(fakeCtx(() => null).ctx)).toBeNull(); // not configured
    resetManagerCache();
  });
});
