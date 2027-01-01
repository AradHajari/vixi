import {
  makeMcpAppHost,
  McpAppHostRefusal,
  type McpAppHostOptions,
} from "@t3tools/client-runtime/mcp-apps";
import { VixiMemoryRequest } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

// Up to version 0.2 it was called Nightbook, and its pages are still in chats.
const API = /^(?:ui:\/\/(?:vixi-memory|nightbook)|nightbook:\/)\/api\//;
/** What its own window is told beside what the protocol has: that the person looks at it. */
export const MAY_WRITE = { "vixi-memory": { write: true }, nightbook: { write: true } } as const;

const isVixiMemoryRequest = Schema.is(VixiMemoryRequest);

const refuse = async (): Promise<never> => {
  throw new McpAppHostRefusal({ message: "Not available here." });
};

/** Sends what Vixi Memory's page asks for to Vixi Memory itself, so no agent takes part. */
export function vixiMemoryRequests(
  request: (input: VixiMemoryRequest) => Promise<unknown>,
): Pick<McpAppHostOptions, "readResource" | "callTool"> {
  return {
    readResource: async ({ uri }) => {
      if (!API.test(uri)) return refuse();
      const answer = await request({ method: "GET", path: uri.replace(API, "/api/") });
      return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(answer) }] };
    },
    callTool: async ({ name, arguments: input }) =>
      name === "window" && isVixiMemoryRequest(input)
        ? { content: [], structuredContent: await request(input) }
        : refuse(),
  };
}

/** The app's side of Vixi Memory's window. It is an MCP App, the same page an agent shows in a chat. */
export function makeVixiMemoryHost({
  request,
  ...options
}: Pick<McpAppHostOptions, "hostVersion" | "post" | "hostContext" | "openLink"> & {
  readonly request: (input: VixiMemoryRequest) => Promise<unknown>;
}) {
  return makeMcpAppHost({
    ...options,
    ...vixiMemoryRequests(request),
    app: {},
    requestDisplayMode: async () => "fullscreen",
    sendMessage: refuse,
    updateModelContext: refuse,
    downloadFile: refuse,
    onRequestTeardown: () => {},
    onSizeChanged: () => {},
  });
}
