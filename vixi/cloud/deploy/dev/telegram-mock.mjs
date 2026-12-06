// A stand-in for the Telegram Bot API, for the dev stack only (compose.dev.yaml `telegram-mock`): enough of it for
// Vixi's "Create with QR" pairing service (vixi/cloud/accounts src/lib/telegram-pairing.ts) to run end to end
// without a real manager bot. It answers the manager bot's getMe, setWebhook and getManagedBotToken, and a control
// API plays the person who scans the QR code and taps "Create" in Telegram: it delivers the `managed_bot` update to
// the registered webhook through the real edge (Traefik, TLS with the dev CA), as Telegram would.
//
//   POST /control/create-bot {username, name?, ownerId?}  -> delivers the update; {ok, webhookStatus, bot}
//   GET  /control/state                                   -> {webhook, bots, tokenRequests}
//
// No dependencies; node:26.
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";

const MANAGER_USERNAME = process.env.MOCK_MANAGER_USERNAME ?? "vixi_dev_manager_bot";
const EDGE_HOST = process.env.MOCK_EDGE_HOST ?? "traefik"; // where the webhook's host name is served
const PORT = Number(process.env.PORT ?? 8081);

const state = { webhook: null, secret: null, bots: [], tokenRequests: 0 };
let nextBotId = 7000000001;

function json(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(raw) });
  res.end(raw);
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
  }
}

/** POST the update to the registered webhook through the edge, keeping the name for TLS (SNI) and routing. */
function deliver(update) {
  const url = new URL(state.webhook);
  const body = JSON.stringify(update);
  const headers = {
    host: url.host,
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...(state.secret ? { "x-telegram-bot-api-secret-token": state.secret } : {}),
  };
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      { host: EDGE_HOST, port: url.port || (url.protocol === "https:" ? 443 : 80), servername: url.hostname,
        method: "POST", path: url.pathname + url.search, headers },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const managerMethods = {
  getMe: () => ({ id: 6000000001, is_bot: true, first_name: "Vixi Dev Manager", username: MANAGER_USERNAME,
    can_manage_bots: true }),
  setWebhook: (p) => {
    state.webhook = p.url;
    state.secret = p.secret_token ?? null;
    return true;
  },
  getManagedBotToken: (p) => {
    state.tokenRequests += 1;
    const bot = state.bots.find((b) => String(b.id) === String(p.user_id));
    if (!bot) throw Object.assign(new Error("Bad Request: bot not found"), { code: 400 });
    return bot.token;
  },
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://mock");
    const api = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
    if (api) {
      const fn = managerMethods[api[2]];
      if (!fn) return json(res, 404, { ok: false, error_code: 404, description: "Not Found: method not found" });
      try {
        return json(res, 200, { ok: true, result: fn(await readJson(req)) });
      } catch (err) {
        return json(res, err.code ?? 400, { ok: false, error_code: err.code ?? 400, description: err.message });
      }
    }
    if (url.pathname === "/control/state" && req.method === "GET") {
      return json(res, 200, { webhook: state.webhook, secretSet: Boolean(state.secret), bots: state.bots,
        tokenRequests: state.tokenRequests });
    }
    if (url.pathname === "/control/create-bot" && req.method === "POST") {
      const p = await readJson(req);
      if (!state.webhook) return json(res, 409, { ok: false, error: "no webhook registered yet" });
      const id = nextBotId++;
      const bot = { id, username: String(p.username), first_name: p.name ?? "Vixi",
        token: `${id}:${createHash("sha256").update(`mock-${id}`).digest("base64url").slice(0, 35)}` };
      state.bots.push(bot);
      const owner = { id: Number(p.ownerId ?? 424242), is_bot: false, first_name: "Dev" };
      const webhookStatus = await deliver({
        update_id: id,
        managed_bot: { user: owner, bot: { id, is_bot: true, first_name: bot.first_name, username: bot.username } },
      });
      return json(res, 200, { ok: true, webhookStatus, bot: { id, username: bot.username, token: bot.token } });
    }
    json(res, 404, { ok: false });
  } catch (err) {
    json(res, 500, { ok: false, error: String(err) });
  }
});

server.listen(PORT, () => console.log(`telegram-mock on :${PORT} (manager @${MANAGER_USERNAME})`));
