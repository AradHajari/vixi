import {
  makeMcpAppHost,
  McpAppHostRefusal,
  type McpAppHostOptions,
} from "@t3tools/client-runtime/mcp-apps";
import { NightbookRequest } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

// Claude Code passes on only `ui://` addresses, so the page may use either.
const API = /^(?:nightbook:\/\/api|ui:\/\/nightbook\/api)\//;
const isNightbookRequest = Schema.is(NightbookRequest);

const refuse = async (): Promise<never> => {
  throw new McpAppHostRefusal({ message: "Not available here." });
};

/** Sends what Nightbook's page asks for to Nightbook itself, so no agent takes part. */
export function nightbookRequests(
  request: (input: NightbookRequest) => Promise<unknown>,
): Pick<McpAppHostOptions, "readResource" | "callTool"> {
  return {
    readResource: async ({ uri }) => {
      if (!API.test(uri)) return refuse();
      const answer = await request({ method: "GET", path: uri.replace(API, "/api/") });
      return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(answer) }] };
    },
    callTool: async ({ name, arguments: input }) =>
      name === "window" && isNightbookRequest(input)
        ? { content: [], structuredContent: await request(input) }
        : refuse(),
  };
}

/** The app's side of Nightbook's window. It is an MCP App, the same page an agent shows in a chat. */
export function makeNightbookHost({
  request,
  ...options
}: Pick<McpAppHostOptions, "hostVersion" | "post" | "hostContext" | "openLink"> & {
  readonly request: (input: NightbookRequest) => Promise<unknown>;
}) {
  return makeMcpAppHost({
    ...options,
    ...nightbookRequests(request),
    app: {},
    requestDisplayMode: async () => "fullscreen",
    sendMessage: refuse,
    updateModelContext: refuse,
    downloadFile: refuse,
    onRequestTeardown: () => {},
    onSizeChanged: () => {},
  });
}
