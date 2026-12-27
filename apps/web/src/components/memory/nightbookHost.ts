import {
  makeMcpAppHost,
  McpAppHostRefusal,
  type McpAppHostOptions,
} from "@t3tools/client-runtime/mcp-apps";
import { NightbookRequest } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const API = "nightbook://api/";
const isNightbookRequest = Schema.is(NightbookRequest);

const refuse = async (): Promise<never> => {
  throw new McpAppHostRefusal({ message: "Not available here." });
};

/**
 * The app's side of Nightbook's window. It is an MCP App, the same page an agent shows in a chat,
 * but here its reads and changes go to Nightbook itself and no agent takes part.
 */
export function makeNightbookHost({
  request,
  ...options
}: Pick<McpAppHostOptions, "hostVersion" | "post" | "hostContext" | "openLink"> & {
  readonly request: (input: NightbookRequest) => Promise<unknown>;
}) {
  return makeMcpAppHost({
    ...options,
    app: {},
    readResource: async ({ uri }) => {
      if (!uri.startsWith(API)) return refuse();
      const answer = await request({ method: "GET", path: `/api/${uri.slice(API.length)}` });
      return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(answer) }] };
    },
    callTool: async ({ name, arguments: input }) =>
      name === "window" && isNightbookRequest(input)
        ? { content: [], structuredContent: await request(input) }
        : refuse(),
    requestDisplayMode: async () => "fullscreen",
    sendMessage: refuse,
    updateModelContext: refuse,
    downloadFile: refuse,
    onRequestTeardown: () => {},
    onSizeChanged: () => {},
  });
}
