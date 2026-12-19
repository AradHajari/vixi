// Wires the store, bridge and chrome_* tools into one MCP handler (cli.ts runs it over stdio; tests call it in-process).
import { fileURLToPath } from "node:url";
import { Bridge } from "./bridge";
import { createMcpHandler } from "./mcp";
import { DeviceStore, PairingCodes, homeDir } from "./store";
import { chromeTools } from "./tools";

declare const __VIXI_MCP_VERSION__: string | undefined;
const VERSION = typeof __VIXI_MCP_VERSION__ === "string" ? __VIXI_MCP_VERSION__ : "dev";
export const DEFAULT_PORT = 19989;

export function createServer(
  o: {
    env?: NodeJS.ProcessEnv;
    port?: number;
    distPath?: string;
    retry?: boolean;
    log?: (m: string) => void;
  } = {},
) {
  const env = o.env ?? process.env;
  const store = new DeviceStore(homeDir(env));
  const codes = new PairingCodes();
  const distPath = o.distPath ?? fileURLToPath(new URL("../dist", import.meta.url));
  const envPort = Number(env.VIXI_CHROME_PORT);
  const port = o.port ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_PORT);
  const bridge = new Bridge({ store, codes, port, distPath, retry: o.retry, log: o.log });
  const handle = createMcpHandler({
    name: "vixi-chrome",
    version: VERSION,
    tools: chromeTools({ bridge, store, codes, distPath }),
  });
  return { bridge, store, codes, handle, distPath };
}
