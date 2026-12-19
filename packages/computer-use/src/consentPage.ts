// Consent fallback for MCP clients without elicitation: a loopback page behind a one-time random token.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import type { DaemonClient } from "./client.ts";
import { isAlwaysAskReason } from "./consent.ts";
import type { ConsentRequest, ConsentScope } from "./protocol.ts";

const SCOPES: ReadonlyArray<ConsentScope> = ["session", "always", "deny"];
const ACCEPTED_SCOPES: ReadonlyArray<ConsentScope> = ["once", "session", "always", "deny"];
const ALWAYS_ASK_SCOPES: ReadonlyArray<ConsentScope> = ["once", "deny"];
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(token: string, pending: ReadonlyArray<ConsentRequest>, setup: string): string {
  const rows = pending
    .map((p) => {
      const scopes = isAlwaysAskReason(p.reason) ? ALWAYS_ASK_SCOPES : SCOPES;
      const appLabel = p.appName?.trim() || p.appId;
      return `<li><b>${escape(appLabel)}</b>: ${escape(p.reason.replaceAll("_", " "))} for agent ${escape(p.threadId)}
<form method="post" action="/respond?t=${token}"><input type="hidden" name="requestId" value="${escape(p.requestId)}">
${scopes.map((s) => `<button name="scope" value="${s}">${s === "once" ? "Allow once" : s === "session" ? "Allow for this session" : s === "always" ? "Always allow" : "Deny"}</button>`).join(" ")}</form></li>`;
    })
    .join("");
  return `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Vixi Computer Use</title>
<body style="font:15px system-ui;max-width:640px;margin:2rem auto"><h1>Vixi Computer Use requests</h1>${setup}
<ul>${rows || "<li>Nothing is waiting.</li>"}</ul><p><a href="/?t=${token}">Refresh</a></p></body>`;
}

export async function startConsentPage(
  daemon: DaemonClient,
): Promise<{ url: string; setSetup(html: string): void }> {
  const token = NodeCrypto.randomBytes(24).toString("hex");
  let setup = "";
  const server = NodeHttp.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.searchParams.get("t") !== token) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/respond") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("utf8")));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const scope = form.get("scope") as ConsentScope | null;
        const requestId = form.get("requestId");
        const done = () => res.writeHead(303, { location: `/?t=${token}` }).end();
        if (!requestId || !scope || !ACCEPTED_SCOPES.includes(scope)) return done();
        daemon
          .request({ method: "consent.respond", params: { requestId, scope } })
          .then(done, done);
      });
      return;
    }
    daemon.request({ method: "consent.list" }).then(
      (pending) => {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(page(token, pending as ConsentRequest[], setup));
      },
      () => res.writeHead(502).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}/?t=${token}`,
    setSetup: (html) => {
      setup = html;
    },
  };
}
