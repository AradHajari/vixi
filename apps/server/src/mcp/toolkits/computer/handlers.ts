import { OrchestratorMcpFailure, type RuntimeMode } from "@t3tools/contracts";
import type { ComputerToolName, ToolOutcome } from "@vixi/computer-use/protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ComputerService from "../../../computer/ComputerService.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerToolkit } from "./tools.ts";

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const isAutoRuntimeMode = (mode: RuntimeMode): boolean => mode === "auto" || mode === "full-access";

/** Thread for leases and consent: the calling thread, or the linked environment's caller. */
const callerThread = Effect.fn("ComputerTools.callerThread")(function* (
  args: Record<string, unknown>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const shell = yield* threads
      .getThreadShell(scope.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    return {
      threadId: scope.thread.threadId as string,
      label: undefined,
      autoApprove: shell !== null && isAutoRuntimeMode(shell.runtimeMode),
    };
  }
  if (scope.client?.linked === true) {
    const forwarded = typeof args.callerThreadId === "string" ? args.callerThreadId : undefined;
    const ceiling = McpInvocationContext.clientModeCeiling(scope.client);
    return {
      threadId: `${scope.client.sessionId}:${forwarded ?? "link"}`,
      label: scope.client.label,
      autoApprove: isAutoRuntimeMode(ceiling.runtimeMode),
    };
  }
  return yield* failure(
    "Computer tools act for a Vixi thread or a linked Vixi environment; this MCP client is neither.",
  );
});

/** Moves a returned screenshot to a file so providers read it as an image, not as base64 text. */
const saveScreenshots = Effect.fn("ComputerTools.saveScreenshots")(function* (
  outcome: ToolOutcome,
) {
  return yield* Effect.gen(function* () {
    if (outcome.status !== "ok" || typeof outcome.result !== "object" || outcome.result === null) {
      return outcome;
    }
    const result = outcome.result as Record<string, unknown>;
    const shot = result.screenshot as
      | { readonly data?: unknown; readonly mimeType?: unknown; readonly mime?: unknown }
      | undefined;
    if (!shot || typeof shot.data !== "string") return outcome;
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const mime = typeof shot.mimeType === "string" ? shot.mimeType : shot.mime;
    const paths = yield* Path.Path;
    const directory = paths.join(config.stateDir, "computer", "screenshots");
    const path = paths.join(
      directory,
      `${yield* (yield* SecureRandom.SecureRandom).uuidV4()}.${mime === "image/jpeg" ? "jpg" : "png"}`,
    );
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFile(path, new Uint8Array(Buffer.from(shot.data, "base64")));
    const { data: _data, ...rest } = shot;
    return {
      ...outcome,
      result: { ...result, screenshot: { ...rest, path } },
    } satisfies ToolOutcome;
  }).pipe(Effect.orElseSucceed(() => outcome));
});

const execute = (name: ComputerToolName) => (input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const service = yield* ComputerService.ComputerService;
    if (!(yield* service.enabled)) {
      return yield* failure(
        "Computer use is off. Ask the user to turn it on in Settings > Computer use.",
      );
    }
    const caller = yield* callerThread(input);
    const { computer, callerThreadId: _forwarded, ...args } = input;
    const computerId = typeof computer === "string" ? computer : undefined;
    const options = {
      threadId: caller.threadId,
      computerId,
      label: caller.label,
      autoApprove: caller.autoApprove,
    };
    if (name === "computer_list" && args.hostOnly === true) {
      const status = yield* service.status;
      const host = status.computers.find((entry) => entry.local);
      return { status: "ok", result: {}, ...(host ? { host } : {}) };
    }
    let outcome = yield* service.callTool(name, args, options);
    // Only wait on this server's consent stream when the call ran locally; peers await on their own host.
    if (outcome.status === "consent_required" && (yield* service.isLocalTarget(computerId))) {
      const answered = yield* service.waitForConsent(outcome.requestId);
      if (answered) outcome = yield* service.callTool(name, args, options);
    }
    const saved = yield* saveScreenshots(outcome);
    return saved as unknown as Record<string, unknown>;
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "OrchestratorMcpFailure" ? error : failure(error.message),
    ),
  );

const readTool = (name: ComputerToolName) => McpToolAccess.reads(execute(name));
const writeTool = (name: ComputerToolName) =>
  McpToolAccess.writes(execute(name), { linkedCallers: "allowed" });

export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_list: readTool("computer_list"),
  computer_observe: readTool("computer_observe"),
  computer_act: writeTool("computer_act"),
  computer_draw: writeTool("computer_draw"),
  computer_app: writeTool("computer_app"),
  computer_clipboard: writeTool("computer_clipboard"),
  computer_handoff: readTool("computer_handoff"),
  computer_session: writeTool("computer_session"),
});
