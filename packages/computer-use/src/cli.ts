#!/usr/bin/env node
import { connectDaemon } from "./client.ts";
import { serve } from "./daemon.ts";
import { fetchDriver } from "./driver/fetch.ts";
import { CUA_DRIVER_VERSION } from "./driver/pin.ts";
import { install } from "./install.ts";
import { runMcpServer } from "./mcpServer.ts";

const USAGE = `vixi-computer <command>
  mcp            stdio MCP server (starts the daemon when needed)
  serve          run the daemon
  install        show MCP setup for T3 Code, Claude Code and Codex (--write to edit settings.json)
  fetch-driver   download and verify the Vixi Computer Use driver (${CUA_DRIVER_VERSION})
  status         driver and permission health`;

async function main(command: string | undefined, args: ReadonlyArray<string>): Promise<void> {
  switch (command) {
    case "mcp":
      return runMcpServer();
    case "serve":
      await serve();
      return;
    case "install":
      process.stdout.write(`${install({ write: args.includes("--write") })}\n`);
      return;
    case "fetch-driver":
      process.stdout.write(
        `Vixi Computer Use driver ${CUA_DRIVER_VERSION} in ${await fetchDriver()}\n`,
      );
      return;
    case "status": {
      const daemon = await connectDaemon();
      process.stdout.write(
        `${JSON.stringify(await daemon.request({ method: "health" }), null, 2)}\n`,
      );
      daemon.close();
      return;
    }
    default:
      process.stdout.write(`${USAGE}\n`);
  }
}

main(process.argv[2], process.argv.slice(3)).catch((error: unknown) => {
  process.stderr.write(
    `vixi-computer: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
