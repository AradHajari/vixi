import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ChromeExtensionBridge from "../../../preview/ChromeExtensionBridge.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export type PreviewBrowserChoice = "auto" | "extension" | "builtin";

export type ExtensionMappedOperation =
  | "status"
  | "open"
  | "navigate"
  | "snapshot"
  | "evaluate"
  | "waitFor"
  | "dialog"
  | "click"
  | "type"
  | "hover"
  | "select"
  | "drag"
  | "upload"
  | "press"
  | "scroll";

export const DEFAULT_EXTENSION_TIMEOUT_MS = 30_000;
export const HANDOFF_DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** The extension's own cap on a handoff (`MAX_HANDOFF_MS`); its tool timeout is a minute longer. */
export const HANDOFF_MAX_TIMEOUT_MS = 15 * 60_000;
const HANDOFF_INVOKE_SLACK_MS = 30_000;

/** How long a handoff waits, and the invoke timeout that lets its own `timedOut` result win. */
export const handoffTimeouts = (requestedMs: number | undefined) => {
  const waitMs = Math.min(requestedMs ?? HANDOFF_DEFAULT_TIMEOUT_MS, HANDOFF_MAX_TIMEOUT_MS);
  return { waitMs, invokeTimeoutMs: waitMs + HANDOFF_INVOKE_SLACK_MS };
};

type Args = Readonly<Record<string, unknown>>;

const ARIA_REF_PREFIX = "aria-ref=";

/** Preview locators (`aria-ref=<ref>` or CSS) become the extension's `ref` / `selector`. */
const translateLocator = (value: unknown): Args => {
  if (typeof value !== "string") return {};
  return value.startsWith(ARIA_REF_PREFIX)
    ? { ref: value.slice(ARIA_REF_PREFIX.length) }
    : { selector: value };
};

/** Renames the preview-shaped fields the extension spells differently; the rest passes through. */
export const toExtensionArgs = (input: Args, tab?: number | string): Args => {
  const { tabId, locator, deltaX, deltaY, urlIncludes, timeoutMs: _timeoutMs, ...rest } = input;
  const tabArg = tab ?? (typeof tabId === "string" ? tabId : undefined);
  return {
    ...rest,
    ...translateLocator(locator),
    ...(deltaX === undefined ? {} : { dx: deltaX }),
    ...(deltaY === undefined ? {} : { dy: deltaY }),
    ...(urlIncludes === undefined ? {} : { url_contains: urlIncludes }),
    ...(tabArg === undefined ? {} : { tab: String(tabArg) }),
  };
};

/** The extension tool for a preview operation, or a reason it only runs in the built-in browser. */
export const toExtensionCall = (
  operation: ExtensionMappedOperation,
  input: Args,
  tab?: number | string,
): { readonly tool: string; readonly args: Args } | { readonly unsupported: string } => {
  const args = toExtensionArgs(input, tab);
  switch (operation) {
    case "status":
      return { tool: "browser.tabs", args };
    case "open":
    case "navigate": {
      if (input.target !== undefined) {
        return {
          unsupported:
            "The user's browser cannot reach dev-server targets by port; pass `url` instead.",
        };
      }
      const { target: _target, reuseExistingTab: _reuse, show: _show, open, ...navigate } = args;
      return {
        tool: operation === "open" ? "browser.open" : "browser.navigate",
        args: open === false ? { ...navigate, background: true } : navigate,
      };
    }
    case "snapshot":
      return { tool: "browser.snapshot", args };
    case "evaluate":
      return { tool: "browser.evaluate", args };
    case "waitFor":
      return {
        tool: "browser.wait",
        args: {
          ...args,
          ...(typeof input.timeoutMs === "number" ? { timeout_ms: input.timeoutMs } : {}),
        },
      };
    case "dialog": {
      const { accept, promptText, ...dialog } = args;
      return {
        tool: "browser.dialog",
        args: {
          ...dialog,
          action: accept === false ? "dismiss" : "accept",
          ...(promptText === undefined ? {} : { text: promptText }),
        },
      };
    }
    case "drag": {
      const { source, target, ...drag } = args;
      return {
        tool: "browser.drag",
        args: { ...drag, from: translateLocator(source), to: translateLocator(target) },
      };
    }
    default:
      return { tool: `browser.${operation}`, args };
  }
};

export const BATCH_STEP_TOOLS = [
  "navigate",
  "click",
  "type",
  "press",
  "hover",
  "select",
  "scroll",
  "drag",
  "upload",
  "form_input",
  "draw",
  "mouse",
  "wait",
  "snapshot",
  "evaluate",
] as const;

const BATCH_STEP_OPERATIONS: Partial<
  Record<(typeof BATCH_STEP_TOOLS)[number], ExtensionMappedOperation>
> = {
  navigate: "navigate",
  click: "click",
  type: "type",
  press: "press",
  hover: "hover",
  select: "select",
  scroll: "scroll",
  drag: "drag",
  upload: "upload",
  wait: "waitFor",
  snapshot: "snapshot",
  evaluate: "evaluate",
};

/** Batch steps get the same argument translation as the matching single preview tool. */
export const toExtensionBatch = (input: {
  readonly steps: ReadonlyArray<{
    readonly tool: (typeof BATCH_STEP_TOOLS)[number];
    readonly args?: Args | undefined;
  }>;
  readonly continueOnError?: boolean | undefined;
  readonly snapshot?: boolean | undefined;
}): { readonly args: Args } | { readonly unsupported: string } => {
  const steps: Array<{ readonly tool: string; readonly args: Args }> = [];
  for (const [index, step] of input.steps.entries()) {
    const operation = BATCH_STEP_OPERATIONS[step.tool];
    if (operation === undefined) {
      steps.push({ tool: step.tool, args: toExtensionArgs(step.args ?? {}) });
      continue;
    }
    const call = toExtensionCall(operation, step.args ?? {});
    if ("unsupported" in call) return { unsupported: `Step ${index + 1}: ${call.unsupported}` };
    steps.push(call);
  }
  return {
    args: {
      steps,
      ...(input.continueOnError === undefined ? {} : { continueOnError: input.continueOnError }),
      ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }),
    },
  };
};

const noExtension = new OrchestratorMcpFailure({
  code: "target_required",
  message:
    "No Vixi browser extension is connected. Call preview_connect_browser to show the user a Connect Chrome card, then wait for them to pair.",
});

/**
 * Which extension device a preview call goes to, or null for the built-in browser. `auto` follows
 * the thread's last explicit choice, so threads that never asked for the user's browser keep using
 * the built-in one.
 */
export const routeToExtension = Effect.fn("PreviewToolkit.routeToExtension")(function* (
  threadId: ThreadId,
  input: {
    readonly browser?: PreviewBrowserChoice | undefined;
    readonly deviceId?: string | undefined;
    readonly tabId?: string | undefined;
  },
  extensionOnly = false,
) {
  const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
  const choice = extensionOnly ? "extension" : (input.browser ?? "auto");
  if (choice === "builtin") {
    yield* bridge.rememberTarget(threadId, "builtin");
    return null;
  }
  const explicit = choice === "extension" || input.deviceId !== undefined;
  if (!explicit && bridge.lastTarget(threadId) !== "extension") return null;
  const target = yield* bridge
    .resolveTarget({ requestedDeviceId: input.deviceId, requestedTab: input.tabId })
    .pipe(
      Effect.mapError(
        (error) => new OrchestratorMcpFailure({ code: "target_required", message: error.message }),
      ),
    );
  if (target === null) {
    if (explicit) return yield* noExtension;
    return null;
  }
  yield* bridge.rememberTarget(threadId, target);
  return target;
});

export const invokeExtension = Effect.fn("PreviewToolkit.invokeExtension")(function* (
  target: { readonly deviceId: string },
  tool: string,
  args: Args,
  timeoutMs: number = DEFAULT_EXTENSION_TIMEOUT_MS,
) {
  const bridge = yield* ChromeExtensionBridge.ChromeExtensionBridge;
  const response = yield* bridge.invoke({ deviceId: target.deviceId, tool, args, timeoutMs }).pipe(
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message:
            error._tag === "BrowserExtensionToolError"
              ? `${tool} failed (${error.code}): ${error.message}`
              : error.message,
        }),
    ),
  );
  // The tab an agent opened or acted on is the one the thread's preview shows live.
  const tab = (response.result as { readonly tab?: unknown } | null)?.tab;
  const tabId = typeof tab === "string" || typeof tab === "number" ? Number(tab) : Number.NaN;
  if (Number.isInteger(tabId)) {
    const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
    yield* bridge.rememberTarget(scope.thread.threadId, { deviceId: target.deviceId, tabId });
  }
  return {
    via: "extension" as const,
    deviceId: target.deviceId,
    tool,
    result: response.result,
    ...(response.truncated ? { truncated: true } : {}),
  };
});
