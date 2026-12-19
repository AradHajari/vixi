import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  OrchestratorMcpFailure,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as ChromeExtensionBridge from "../../../preview/ChromeExtensionBridge.ts";
import {
  type ExtensionMappedOperation,
  handoffTimeouts,
  invokeExtension,
  type PreviewBrowserChoice,
  routeToExtension,
  toExtensionBatch,
  toExtensionCall,
} from "./extension.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  import("@t3tools/contracts").PreviewAutomationError,
  McpInvocationContext.McpInvocationContext | PreviewAutomationBroker.PreviewAutomationBroker
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  let targetTabId = tabId;
  const result = yield* broker.invoke<A>({
    onTargetTab: (resolvedTabId) => {
      targetTabId = resolvedTabId;
    },
    scope,
    operation,
    input,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(tabId === undefined ? {} : { tabId }),
  });
  if (["status", "open", "navigate", "snapshot"].includes(operation)) return { result };
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    result,
    ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
      : {}),
  };
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

interface RoutingInput {
  readonly browser?: PreviewBrowserChoice | undefined;
  readonly deviceId?: string | undefined;
  readonly tabId?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

/** Sends the call to the user's browser when the thread chose it, otherwise runs `builtin`. */
const routed = Effect.fn("PreviewToolkit.routed")(function* <I extends RoutingInput, A, E, R>(
  operation: ExtensionMappedOperation,
  input: I,
  builtin: (input: Omit<NoInfer<I>, "browser" | "deviceId">) => Effect.Effect<A, E, R>,
) {
  const { browser, deviceId, ...rest } = input;
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const target = yield* routeToExtension(scope.thread.threadId, {
    browser,
    deviceId,
    tabId: input.tabId,
  });
  if (target === null) return yield* builtin(rest);
  const call = toExtensionCall(operation, rest, target.tabId);
  if ("unsupported" in call) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: call.unsupported,
    });
  }
  return yield* invokeExtension(target, call.tool, call.args, input.timeoutMs);
});

/** Extension-only tools: the chosen device, or an explicit one. */
const extensionOnly = Effect.fn("PreviewToolkit.extensionOnly")(function* (
  input: { readonly deviceId?: string | undefined; readonly tabId?: string | undefined },
  tool: string,
  args: Readonly<Record<string, unknown>>,
  timeoutMs?: number,
) {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const target = yield* routeToExtension(
    scope.thread.threadId,
    { deviceId: input.deviceId, tabId: input.tabId },
    true,
  );
  if (target === null) return yield* Effect.die("unreachable: extension-only routing");
  const tab = target.tabId ?? input.tabId;
  return yield* invokeExtension(
    target,
    tool,
    { ...args, ...(tab === undefined ? {} : { tab: String(tab) }) },
    timeoutMs,
  );
});

const previewStatus = Effect.fn("PreviewToolkit.status")(function* (input: RoutingInput) {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
  const { browser, deviceId, ...rest } = input;
  const target = yield* routeToExtension(scope.thread.threadId, {
    browser,
    deviceId,
    tabId: input.tabId,
  });
  const state = yield* bridge.state;
  const extension = {
    defaultDeviceId: state.defaultDeviceId,
    lastTarget: bridge.lastTarget(scope.thread.threadId) ?? ("builtin" as const),
    ...(target === null ? {} : { usedDeviceId: target.deviceId }),
    devices: state.devices,
  };
  const builtinTabId = target === null ? rest.tabId : undefined;
  const status = yield* invokeTargeted<PreviewAutomationStatus>(
    "status",
    builtinTabId === undefined ? {} : { tabId: builtinTabId },
  ).pipe(
    // The user's browser still answers when no built-in preview host is connected.
    target === null && state.devices.length === 0
      ? (effect) => effect
      : Effect.catch(() =>
          Effect.succeed<PreviewAutomationStatus>({
            available: false,
            visible: false,
            tabId: null,
            url: null,
            title: null,
            loading: false,
          }),
        ),
  );
  return { ...status, extension };
});

const builtinAct = (
  action: keyof typeof PreviewAutomationActInputs,
  input: { readonly modifiers?: unknown; readonly [key: string]: unknown },
) =>
  // The flat schema offers modifiers to every action; decoding would silently drop them.
  (input.modifiers !== undefined && !("modifiers" in PreviewAutomationActInputs[action].fields)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${action} does not take modifiers; only press does.`,
        }),
      )
    : decodeActInput[action](input).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
        ),
      )
  ).pipe(
    Effect.flatMap((decoded) =>
      invokeTargeted<object>(
        action,
        decoded,
        "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
      ),
    ),
  );

const handlers = {
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    routed("dialog", input, (rest) => invokeTargeted<PreviewAutomationStatus>("dialog", rest)),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) => previewStatus(input ?? {})),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller((input) =>
    routed("open", input, ({ target, url, ...input }) =>
      Effect.gen(function* () {
        const opened = yield* invokeTargeted<PreviewAutomationStatus>(
          "open",
          normalizePreviewOpenInput(
            target === undefined && url !== undefined ? { ...input, url } : input,
          ),
        );
        if (target === undefined || opened.tabId === null) return opened;
        return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
          target,
          tabId: opened.tabId,
        });
      }),
    ),
  ),
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    routed("navigate", input, (rest) =>
      invokeTargeted<PreviewAutomationStatus>("navigate", rest, rest.timeoutMs),
    ),
  ),
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) => {
    const { includeImage, save, interactiveOnly, ...routing } = input ?? {};
    return routed(
      "snapshot",
      { ...routing, ...(interactiveOnly === undefined ? {} : { interactiveOnly }) },
      ({ interactiveOnly: _interactiveOnly, ...operationInput }) =>
        // The saved file is for people, so it keeps the resolution the agent's image is capped below.
        invokeTargeted<PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata>("snapshot", {
          ...operationInput,
          ...(save === true ? { fullScreenshot: true } : {}),
          ...(includeImage === true || save === true ? {} : { pixelsRequired: false }),
        }),
    );
  }),
  preview_act: McpToolAccess.actsAsCaller(({ action, browser, deviceId, force, ...input }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const target = yield* routeToExtension(scope.thread.threadId, {
        browser,
        deviceId,
        tabId: input.tabId,
      });
      if (target === null) return yield* builtinAct(action, input);
      const call = toExtensionCall(
        action,
        { ...input, ...(force === undefined ? {} : { force }) },
        target.tabId,
      );
      if ("unsupported" in call) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: call.unsupported,
        });
      }
      return yield* invokeExtension(target, call.tool, call.args, input.timeoutMs);
    }),
  ),
  preview_evaluate: McpToolAccess.actsAsCaller((input) =>
    routed("evaluate", input, ({ tabId, ...rest }) =>
      invoke<unknown>("evaluate", rest, undefined, tabId).pipe(
        Effect.map(({ result, toolIcon }) => ({
          value: result ?? null,
          ...(toolIcon ? { toolIcon } : {}),
        })),
      ),
    ),
  ),
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    routed("waitFor", input, (rest) => invokeTargeted<object>("waitFor", rest, rest.timeoutMs)),
  ),
  preview_batch: McpToolAccess.actsAsCaller((input) => {
    const batch = toExtensionBatch(input);
    return "unsupported" in batch
      ? Effect.fail(
          new OrchestratorMcpFailure({ code: "invalid_request", message: batch.unsupported }),
        )
      : extensionOnly(input, "browser.batch", batch.args, 120_000);
  }),
  preview_draw: McpToolAccess.actsAsCaller(({ deviceId: _deviceId, tabId: _tabId, ...args }) =>
    extensionOnly({ deviceId: _deviceId, tabId: _tabId }, "browser.draw", args, 60_000),
  ),
  preview_mouse: McpToolAccess.actsAsCaller(({ deviceId: _deviceId, tabId: _tabId, ...args }) =>
    extensionOnly({ deviceId: _deviceId, tabId: _tabId }, "browser.mouse", args),
  ),
  preview_handoff: McpToolAccess.actsAsCaller(({ deviceId, tabId, timeoutMs, message }) => {
    const { waitMs, invokeTimeoutMs } = handoffTimeouts(timeoutMs);
    return extensionOnly(
      { deviceId, tabId },
      "browser.handoff",
      { message, timeoutMs: waitMs },
      invokeTimeoutMs,
    );
  }),
  preview_connect_browser: McpToolAccess.actsAsCaller(() =>
    Effect.gen(function* () {
      const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
      // The web card prefixes a relative pairing URL with the origin the user reaches Vixi at.
      return yield* bridge
        .connectRequest({ server: "" })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
    }),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}).pipe(
      Effect.map((status) => ({ ...status, maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES })),
    ),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});
