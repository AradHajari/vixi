// `vixi-computer mcp`: a stdio MCP server exposing the computer_* tools by forwarding to the daemon.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { connectDaemon, defaultSocketPath, type DaemonClient } from "./client.ts";
import { isAlwaysAskReason } from "./consent.ts";
import { startConsentPage } from "./consentPage.ts";
import type {
  ApprovalMode,
  CallerContext,
  ComputerToolName,
  ConsentReason,
  ConsentScope,
  ToolOutcome,
} from "./protocol.ts";
import { COMPUTER_TOOLS } from "./tools.ts";

const CLI_PATH = NodeURL.fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "./cli.ts" : "./cli.mjs", import.meta.url),
);

export async function connectOrStartDaemon(
  socketPath = defaultSocketPath(),
): Promise<DaemonClient> {
  try {
    return await connectDaemon(socketPath);
  } catch {
    const child = NodeChildProcess.spawn(process.execPath, [CLI_PATH, "serve"], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      try {
        return await connectDaemon(socketPath);
      } catch {
        // not listening yet
      }
    }
    throw new Error("could not start the vixi-computer daemon");
  }
}

type JsonRpc = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};

export function toMcpContent(outcome: ToolOutcome): Array<Record<string, unknown>> {
  if (outcome.status !== "ok") return [{ type: "text", text: JSON.stringify(outcome) }];
  const result = (outcome.result ?? {}) as Record<string, unknown>;
  const {
    screenshot: image,
    screen_text: screenText,
    ...rest
  } = result as { screenshot?: { mime: string; data: string }; screen_text?: string };
  return [
    { type: "text", text: JSON.stringify({ status: "ok", result: rest }) },
    ...(typeof screenText === "string" ? [{ type: "text", text: screenText }] : []),
    ...(image ? [{ type: "image", mimeType: image.mime, data: image.data }] : []),
  ];
}

export function resolveMcpApprovalMode(env: NodeJS.ProcessEnv = process.env): ApprovalMode {
  if (env.VIXI_COMPUTER_REQUIRE_APPROVAL === "1") return "ask";
  const mode = env.VIXI_COMPUTER_APPROVAL_MODE?.trim().toLowerCase();
  if (mode === "ask") return "ask";
  if (mode === "auto" || env.VIXI_COMPUTER_AUTO_APPROVE === "1") return "auto";
  // Standalone MCP defaults to auto so hosts do not block every routine action behind elicitation.
  return "auto";
}

function elicitationMessage(
  outcome: Extract<ToolOutcome, { status: "consent_required" }>,
  friendlyName: string,
): string {
  switch (outcome.reason) {
    case "control_app":
    case "protected_app":
      return `Allow Vixi Computer Use to control ${friendlyName} on ${outcome.device}?`;
    case "kill_app":
      return `Allow Vixi Computer Use to force quit ${friendlyName} on ${outcome.device}?`;
    case "clipboard":
      return `Allow Vixi Computer Use to access the clipboard on ${outcome.device}?`;
    case "full_screen":
      return `Allow Vixi Computer Use to capture the full screen on ${outcome.device}?`;
    case "recording":
      return `Allow Vixi Computer Use to record ${friendlyName} on ${outcome.device}?`;
  }
}

export function buildElicitationParams(
  outcome: Extract<ToolOutcome, { status: "consent_required" }>,
): Record<string, unknown> {
  const friendlyName = outcome.appName?.trim() || outcome.appId;
  const alwaysAsk = isAlwaysAskReason(outcome.reason);
  const scopeField = alwaysAsk
    ? {
        type: "string",
        default: "once",
        oneOf: [{ const: "once", title: "Allow once" }],
        title: "Allow",
      }
    : {
        type: "string",
        default: "session",
        oneOf: [
          { const: "session", title: "Allow for this session" },
          { const: "always", title: "Always allow" },
        ],
        title: "Allow",
      };
  return {
    message: elicitationMessage(outcome, friendlyName),
    requestedSchema: {
      type: "object",
      properties: { scope: scopeField },
      required: ["scope"],
    },
    _meta: alwaysAsk
      ? { app_name: friendlyName }
      : { app_name: friendlyName, persist: ["session", "always"] },
  };
}

export function parseElicitationScope(
  result: { action?: string; content?: { scope?: ConsentScope } } | undefined,
  reason: ConsentReason,
): ConsentScope {
  if (result?.action !== "accept") return "deny";
  if (result.content?.scope) return result.content.scope;
  return isAlwaysAskReason(reason) ? "once" : "session";
}

export async function runMcpServer(): Promise<void> {
  let daemon: DaemonClient | undefined;
  let connecting: Promise<DaemonClient> | undefined;
  const getDaemon = async (): Promise<DaemonClient> => {
    if (daemon) return daemon;
    connecting ??= connectOrStartDaemon()
      .then((client) => {
        daemon = client;
        client.onClose(() => {
          if (daemon === client) daemon = undefined;
        });
        return client;
      })
      .finally(() => {
        connecting = undefined;
      });
    return connecting;
  };
  await getDaemon();
  const approvalMode = resolveMcpApprovalMode();
  let clientName = "agent";
  let elicitation = false;
  let nextOutgoing = 1;
  const outgoing = new Map<number, (message: JsonRpc) => void>();
  let consentPage: Awaited<ReturnType<typeof startConsentPage>> | undefined;
  const caller = (): CallerContext => ({
    threadId: process.env.VIXI_THREAD_ID ?? `mcp-${process.pid}`,
    label: process.env.VIXI_AGENT_LABEL ?? clientName,
    autoApprove: approvalMode === "auto",
  });
  const write = (message: JsonRpc) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const ask = (method: string, params: unknown) =>
    new Promise<JsonRpc>((resolve) => {
      const id = nextOutgoing++;
      outgoing.set(id, resolve);
      write({ jsonrpc: "2.0", id, method, params: params as Record<string, unknown> });
    });

  const elicit = async (
    outcome: Extract<ToolOutcome, { status: "consent_required" }>,
  ): Promise<ConsentScope> => {
    const reply = await ask("elicitation/create", buildElicitationParams(outcome));
    const result = reply.result as
      | { action?: string; content?: { scope?: ConsentScope } }
      | undefined;
    return parseElicitationScope(result, outcome.reason);
  };

  const callTool = async (name: ComputerToolName, args: Record<string, unknown>) => {
    const run = async () =>
      (await getDaemon()).request({
        method: "tool.call",
        params: { name, args, caller: caller() },
      }) as Promise<ToolOutcome>;
    let outcome = await run();
    if (outcome.status === "consent_required" && elicitation) {
      const scope = await elicit(outcome);
      await (
        await getDaemon()
      ).request({
        method: "consent.respond",
        params: { requestId: outcome.requestId, scope },
      });
      outcome = await run();
    }
    const content = toMcpContent(outcome);
    if (outcome.status === "consent_required" || outcome.status === "setup_required") {
      consentPage ??= await startConsentPage(await getDaemon());
      if (outcome.status === "setup_required") {
        consentPage.setSetup(
          `<h2>Setup needed</h2><ul>${outcome.actions.map((a) => `<li>${a.label}${a.url ? `: <code>${a.url}</code>` : ""}</li>`).join("")}</ul>`,
        );
      }
      content.push({
        type: "text",
        text: `Ask the user to open ${consentPage.url} to ${outcome.status === "setup_required" ? "finish setup" : "allow or deny this"}, then call the tool again.`,
      });
    }
    return { content, isError: outcome.status === "error" || outcome.status === "blocked" };
  };

  const handle = async (message: JsonRpc): Promise<unknown> => {
    switch (message.method) {
      case "initialize": {
        const params = message.params ?? {};
        clientName = (
          (params.clientInfo as { name?: string } | undefined)?.name ?? clientName
        ).slice(0, 24);
        elicitation =
          typeof (params.capabilities as { elicitation?: unknown } | undefined)?.elicitation ===
          "object";
        return {
          protocolVersion: (params.protocolVersion as string | undefined) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "vixi-computer", version: "0.1.0" },
          instructions:
            "Vixi Computer Use controls native desktop apps in the background without stealing the user's screen or focus. Start with computer_list; prefer vixi-chrome (chrome_*) for web pages and web canvases. Be fast and token-efficient: use query and screenshot: false when the accessibility tree suffices, and batch up to 25 steps in one computer_act call with look_after: true. Use high_res: true and computer_draw (Bézier/polylines) when delicate pixel precision is needed. Never type passwords, 2FA codes, or payment details: use computer_handoff. Close temporary windows you opened when done; keep open apps or windows the user asked for or was already using.",
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: COMPUTER_TOOLS };
      case "tools/call": {
        const params = message.params as {
          name: ComputerToolName;
          arguments?: Record<string, unknown>;
        };
        if (!COMPUTER_TOOLS.some((t) => t.name === params.name))
          throw new Error(`unknown tool ${params.name}`);
        return callTool(params.name, params.arguments ?? {});
      }
      default:
        throw Object.assign(new Error(`method not found: ${message.method}`), { code: -32601 });
    }
  };

  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message: JsonRpc;
      try {
        message = JSON.parse(line) as JsonRpc;
      } catch {
        continue;
      }
      if (message.method === undefined && typeof message.id === "number") {
        outgoing.get(message.id)?.(message);
        outgoing.delete(message.id);
        continue;
      }
      if (message.id === undefined) continue;
      const id = message.id;
      handle(message).then(
        (result) => write({ jsonrpc: "2.0", id, result }),
        (error: Error & { code?: number }) =>
          write({
            jsonrpc: "2.0",
            id,
            error: { code: error.code ?? -32603, message: error.message },
          }),
      );
    }
  });
  process.stdin.on("end", () => {
    const current = daemon;
    const done = () => {
      current?.close();
      process.exit(0);
    };
    if (!current) {
      process.exit(0);
      return;
    }
    current.request({ method: "stop", params: { threadId: caller().threadId } }).then(done, done);
  });
}
