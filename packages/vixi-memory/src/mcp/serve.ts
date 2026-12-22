// The stdio MCP server every outside agent registers. stdout carries only MCP frames; logs go to stderr.
import type * as NodeStream from "node:stream";

import type { MemoryPaths } from "../core/paths.ts";
import { createCliEmbedder } from "../cli/embedder.ts";
import {
  cwdContext,
  hasDisplay,
  openInBrowser,
  openStore,
  startSync,
  VERSION,
} from "../cli/runtime.ts";
import { consolidateDaily } from "../cli/upkeep.ts";
import { DEFAULT_UI_PORT, startUiServer, type UiServer } from "../server/uiServer.ts";
import { buildInstructions, GUIDANCE, injectsInstructions, primerBlock } from "./autoPrimer.ts";
import { createMcpHandler, serveStdio } from "./protocol.ts";
import { memoryResources, memoryTools } from "./tools.ts";

export async function runMcpServer(options: {
  readonly paths: MemoryPaths;
  readonly client?: string | undefined;
  readonly compat?: "openmemory" | undefined;
  /** False when a SessionStart hook or the host already gives the agent its primer. */
  readonly autoPrimer?: boolean | undefined;
  /** Directory whose repo scopes this session. Defaults to the process cwd. */
  readonly cwd?: string | undefined;
  readonly input?: NodeStream.Readable;
  readonly output?: NodeStream.Writable;
}): Promise<void> {
  const log = (message: string) => process.stderr.write(`[growthring] ${message}\n`);
  const store = openStore(options.paths);
  const context = cwdContext(options.cwd);
  const embedder = createCliEmbedder({ modelsDir: options.paths.models });
  // Before the first answer, so the primer below is built from the settled state.
  try {
    consolidateDaily(store);
  } catch (error) {
    log(`consolidation skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  let ui: Promise<UiServer> | undefined;
  const sync = await startSync(
    store,
    options.paths,
    () => void ui?.then((server) => server.notify()),
    log,
  );

  const autoPrimer = options.autoPrimer !== false;
  let block: string | undefined;
  const sessionPrimer = () => {
    try {
      return (block ??= primerBlock(store.primer(context).text));
    } catch (error) {
      log(`primer skipped: ${error instanceof Error ? error.message : String(error)}`);
      return (block = "");
    }
  };
  let primerPending = autoPrimer && !injectsInstructions(options.client);

  const openUi = async (open: boolean) => {
    ui ??= startUiServer({
      store,
      paths: options.paths,
      sync,
      port: DEFAULT_UI_PORT,
      context,
      embedder,
    });
    let server: UiServer;
    try {
      server = await ui;
    } catch (error) {
      ui = undefined;
      throw error;
    }
    if (!open) return { url: server.exchangeUrl(), opened: false };
    openInBrowser(server.exchangeUrl());
    return { url: server.url, opened: true };
  };

  const handle = createMcpHandler({
    name: "growthring",
    version: VERSION,
    instructions: (clientName) => {
      if (!autoPrimer) return GUIDANCE;
      primerPending &&= !injectsInstructions(clientName);
      return buildInstructions(sessionPrimer());
    },
    tools: memoryTools({
      store,
      context,
      provider: options.client,
      compat: options.compat,
      embedder,
      takeSessionPrimer: () => {
        if (!primerPending) return "";
        primerPending = false;
        return sessionPrimer();
      },
      onWrite: () => {
        void embedder.backfill(store);
        sync?.notifyLocalWrite();
        void ui?.then(
          (server) => server.notify(),
          () => {},
        );
      },
      openUi,
      openByDefault: hasDisplay(),
    }),
    resources: memoryResources({ store, context }),
  });

  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      await Promise.allSettled([sync?.stop(), ui?.then((server) => server.close())]);
      store.close();
    })());
  const exit = () => void stop().finally(() => process.exit(0));
  process.once("SIGINT", exit);
  process.once("SIGTERM", exit);
  await serveStdio(handle, options.input ?? process.stdin, options.output ?? process.stdout);
  await stop();
}
