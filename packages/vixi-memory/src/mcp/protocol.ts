// Just enough MCP (JSON-RPC 2.0 over newline-delimited stdio) for tools and resources.
import type * as NodeStream from "node:stream";

export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const DEFAULT_PROTOCOL = "2025-06-18";

export interface CallResult {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

export interface ToolDef {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint: false;
  };
  readonly run: (args: Record<string, unknown>) => Promise<CallResult> | CallResult;
}

export interface ResourceDef {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
  readonly read: () => string;
}

type Json = Record<string, unknown>;

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function createMcpHandler(options: {
  readonly name: string;
  readonly version: string;
  /** Called on the first `initialize`; the answer is then frozen, so prompt caches stay valid. */
  readonly instructions?: ((clientName: string | undefined) => string) | undefined;
  readonly tools: ReadonlyArray<ToolDef>;
  readonly resources: ReadonlyArray<ResourceDef>;
}) {
  const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
  const resources = new Map(options.resources.map((resource) => [resource.uri, resource]));
  let instructions: string | undefined;
  return async function handle(message: unknown): Promise<Json | null> {
    if (!isRecord(message) || typeof message.method !== "string") {
      return isRecord(message) && "id" in message
        ? rpcError(message.id, -32600, "Invalid request")
        : null;
    }
    const isNote = !("id" in message) || message.id === null;
    const params = isRecord(message.params) ? message.params : {};
    const ok = (result: unknown) => (isNote ? null : { jsonrpc: "2.0", id: message.id, result });
    const fail = (code: number, text: string) => (isNote ? null : rpcError(message.id, code, text));
    switch (message.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const client = isRecord(params.clientInfo) ? params.clientInfo.name : undefined;
        instructions ??= options.instructions?.(typeof client === "string" ? client : undefined);
        return ok({
          protocolVersion:
            typeof asked === "string" && SUPPORTED_PROTOCOLS.includes(asked)
              ? asked
              : DEFAULT_PROTOCOL,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: options.name, version: options.version },
          ...(instructions === undefined ? {} : { instructions }),
        });
      }
      case "notifications/initialized":
        return null;
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: options.tools.map(({ name, title, description, inputSchema, annotations }) => ({
            name,
            title,
            description,
            inputSchema,
            annotations,
          })),
        });
      case "tools/call": {
        const tool = typeof params.name === "string" ? tools.get(params.name) : undefined;
        if (tool === undefined) return fail(-32602, `Unknown tool: ${String(params.name)}`);
        try {
          return ok(await tool.run(isRecord(params.arguments) ? params.arguments : {}));
        } catch (error) {
          return ok({ content: [{ type: "text", text: errorMessage(error) }], isError: true });
        }
      }
      case "resources/list":
        return ok({
          resources: options.resources.map(({ uri, name, description, mimeType }) => ({
            uri,
            name,
            description,
            mimeType,
          })),
        });
      case "resources/templates/list":
        return ok({ resourceTemplates: [] });
      case "resources/read": {
        const resource = typeof params.uri === "string" ? resources.get(params.uri) : undefined;
        if (resource === undefined)
          return fail(-32002, `Resource not found: ${String(params.uri)}`);
        try {
          return ok({
            contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: resource.read() }],
          });
        } catch (error) {
          return fail(-32603, errorMessage(error));
        }
      }
      default:
        return fail(-32601, `Method not found: ${message.method}`);
    }
  };
}

/** Reads newline-delimited JSON-RPC from `input` and writes answers to `output`. */
export function serveStdio(
  handle: (message: unknown) => Promise<Json | null>,
  input: NodeStream.Readable,
  output: NodeStream.Writable,
): Promise<void> {
  let buffer = "";
  const write = (body: unknown) => output.write(`${JSON.stringify(body)}\n`);
  const line = (raw: string) => {
    const text = raw.trim();
    if (text === "") return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      write(rpcError(null, -32700, "Parse error"));
      return;
    }
    for (const one of Array.isArray(message) ? message : [message]) {
      void handle(one).then(
        (response) => response && write(response),
        (error) =>
          write(rpcError(isRecord(one) ? (one.id ?? null) : null, -32603, errorMessage(error))),
      );
    }
  };
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      line(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
    }
  });
  return new Promise((resolve) => input.on("end", () => resolve()));
}
