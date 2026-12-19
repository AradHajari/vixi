import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Mirrors `@vixi/computer-use` protocol.ts; kept separate so contracts stay dependency-free. */
export const ComputerPermission = Schema.Literals([
  "driver",
  "accessibility",
  "screen_recording",
  "display",
]);
export type ComputerPermission = typeof ComputerPermission.Type;

export const ComputerConsentScope = Schema.Literals(["once", "session", "always", "deny"]);
export type ComputerConsentScope = typeof ComputerConsentScope.Type;

export const ComputerConsentReason = Schema.Literals([
  "control_app",
  "protected_app",
  "clipboard",
  "recording",
  "kill_app",
  "full_screen",
]);
export type ComputerConsentReason = typeof ComputerConsentReason.Type;

export const ComputerSetupAction = Schema.Struct({
  permission: ComputerPermission,
  label: Schema.String,
  url: Schema.optional(Schema.String),
});
export type ComputerSetupAction = typeof ComputerSetupAction.Type;

/** One computer an agent can drive: this machine or a peer-linked environment. */
export const ComputerHost = Schema.Struct({
  /** `local` or the peer environment id. */
  computerId: TrimmedNonEmptyString,
  label: Schema.String,
  platform: Schema.Literals(["darwin", "linux", "win32"]),
  local: Schema.Boolean,
  reachable: Schema.Boolean,
  ready: Schema.Boolean,
  missing: Schema.Array(ComputerPermission),
  actions: Schema.Array(ComputerSetupAction),
  driverVersion: Schema.optional(Schema.String),
});
export type ComputerHost = typeof ComputerHost.Type;

export const ComputerStatus = Schema.Struct({
  enabled: Schema.Boolean,
  defaultComputerId: Schema.optional(Schema.String),
  computers: Schema.Array(ComputerHost),
  allowedApps: Schema.optional(Schema.Array(Schema.String)),
});
export type ComputerStatus = typeof ComputerStatus.Type;

export const ComputerConsentRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  computerId: Schema.String,
  threadId: Schema.String,
  appId: Schema.String,
  appName: Schema.optional(Schema.String),
  windowId: Schema.optional(Schema.Number),
  reason: ComputerConsentReason,
  createdAt: Schema.Number,
});
export type ComputerConsentRequest = typeof ComputerConsentRequest.Type;

export const ComputerConsentRespondInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  scope: ComputerConsentScope,
});

export const ComputerSettingsInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  defaultComputerId: Schema.optional(Schema.String),
  /** appIds removed from the "always" allow list. */
  revokeApps: Schema.optional(Schema.Array(Schema.String)),
});

export const ComputerStopInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  computerId: Schema.optional(Schema.String),
});

export const ComputerAuditEntry = Schema.Struct({
  at: Schema.Number,
  threadId: Schema.String,
  tool: Schema.String,
  appId: Schema.optional(Schema.String),
  outcome: Schema.String,
});
export type ComputerAuditEntry = typeof ComputerAuditEntry.Type;

export const ComputerStreamSubscribeInput = Schema.Struct({
  computerId: Schema.String,
  windowId: Schema.Number,
  maxFps: Schema.optional(Schema.Number),
});

export const ComputerStreamFrame = Schema.Struct({
  seq: Schema.Number,
  windowId: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  mime: Schema.Literals(["image/jpeg", "image/png"]),
  data: Schema.String,
  cursor: Schema.optional(
    Schema.Struct({
      x: Schema.Number,
      y: Schema.Number,
      label: Schema.String,
      action: Schema.optional(Schema.String),
    }),
  ),
  at: Schema.Number,
});
export type ComputerStreamFrame = typeof ComputerStreamFrame.Type;

export class ComputerError extends Schema.TaggedError<ComputerError>()("ComputerError", {
  reason: Schema.Literals(["unavailable", "not_found", "setup_required", "failed"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return `Computer use ${this.reason}: ${this.detail}`;
  }
}
