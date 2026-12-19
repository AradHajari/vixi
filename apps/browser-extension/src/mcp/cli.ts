// vixi-chrome: a stdio MCP server that drives the user's Chrome through the Vixi extension, without the Vixi server.
// stdout carries only MCP frames; logs go to stderr.
import { serveStdio } from "./mcp";
import { createServer } from "./server";

async function main() {
  const log = (m: string) => process.stderr.write(`[vixi-chrome] ${m}\n`);
  const { bridge, handle } = createServer({ retry: true, log });
  const started = bridge.start();
  const done = serveStdio(
    async (msg) => {
      await started;
      return handle(msg);
    },
    process.stdin,
    process.stdout,
  );
  const stop = () => void bridge.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await done;
  stop();
}

void main();
