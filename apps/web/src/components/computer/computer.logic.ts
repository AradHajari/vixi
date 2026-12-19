import type {
  ComputerConsentReason,
  ComputerConsentRequest,
  ComputerConsentScope,
  ComputerHost,
  ComputerStatus,
  ComputerStreamFrame,
} from "@t3tools/contracts";

const ALWAYS_ASK_REASONS: ReadonlySet<ComputerConsentReason> = new Set([
  "clipboard",
  "recording",
  "kill_app",
  "protected_app",
  "full_screen",
]);

/** Scopes a consent card offers: sensitive reasons never persist beyond a single action. */
export function consentScopesForReason(
  reason: ComputerConsentReason,
): ReadonlyArray<ComputerConsentScope> {
  return ALWAYS_ASK_REASONS.has(reason) ? ["deny", "once"] : ["deny", "always", "session", "once"];
}

/** Readable app label for bundle ids like `com.apple.mail` or exe names like `Code.exe`. */
export function formatComputerAppName(appId: string): string {
  const trimmed = appId.trim();
  if (!trimmed) return appId;
  if (/\.exe$/i.test(trimmed)) return trimmed.slice(0, -4);
  if (/^[a-z0-9-]+(?:\.[a-z0-9_-]+)+$/i.test(trimmed)) {
    const tail = trimmed.split(".").at(-1) ?? trimmed;
    const words = tail.replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
    return words.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  }
  return trimmed;
}

export function threadConsentRequests(
  requests: ReadonlyArray<ComputerConsentRequest>,
  threadId: string,
): ReadonlyArray<ComputerConsentRequest> {
  return requests
    .filter((request) => request.threadId === threadId)
    .toSorted((a, b) => a.createdAt - b.createdAt);
}

/** The computer a request targets, else the default, else this machine. */
export function chosenComputer(
  status: ComputerStatus,
  computerId?: string,
): ComputerHost | undefined {
  const id = computerId ?? status.defaultComputerId ?? "local";
  return status.computers.find((computer) => computer.computerId === id);
}

export interface ComputerSetupNeed {
  readonly computer: ComputerHost;
  readonly alternatives: ReadonlyArray<ComputerHost>;
}

/** Setup to finish before the thread's agent can act: only while computer use is on and in use. */
export function computerSetupNeed(
  status: ComputerStatus | null,
  pending: ReadonlyArray<ComputerConsentRequest>,
  inUse: boolean,
): ComputerSetupNeed | null {
  if (status === null || !status.enabled || (!inUse && pending.length === 0)) return null;
  const computer = chosenComputer(status, pending[0]?.computerId);
  if (computer === undefined || computer.ready) return null;
  return {
    computer,
    alternatives: status.computers.filter(
      (other) => other.computerId !== computer.computerId && other.ready && other.reachable,
    ),
  };
}

/** Frames flow only while someone can see them: the host captures only while subscribed. */
export function shouldStream(input: {
  readonly intersecting: boolean;
  readonly documentVisible: boolean;
  readonly paused: boolean;
}): boolean {
  return input.intersecting && input.documentVisible && !input.paused;
}

export interface CursorPlacement {
  readonly left: string;
  readonly top: string;
  /** The label goes toward the side with more room. */
  readonly labelSide: "left" | "right";
}

/** The agent cursor as percentages of the frame, so it scales with the rendered image. */
export function cursorPlacement(
  frame: Pick<ComputerStreamFrame, "width" | "height" | "cursor">,
): CursorPlacement | null {
  const { cursor, width, height } = frame;
  if (cursor === undefined || width <= 0 || height <= 0) return null;
  if (cursor.x < 0 || cursor.y < 0 || cursor.x > width || cursor.y > height) return null;
  return {
    left: `${(cursor.x / width) * 100}%`,
    top: `${(cursor.y / height) * 100}%`,
    labelSide: cursor.x / width > 0.5 ? "left" : "right",
  };
}
