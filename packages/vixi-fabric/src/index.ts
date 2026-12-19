import * as Schema from "effect/Schema";

export const CapabilityGroup = Schema.Literals([
  "memory",
  "handoff",
  "blackboard",
  "computer-use",
  "browser",
  "connectors",
  "devices",
  "notifications",
]);
export type CapabilityGroup = typeof CapabilityGroup.Type;

export const CapabilityProfile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabledGroups: Schema.Array(CapabilityGroup),
});
export type CapabilityProfile = typeof CapabilityProfile.Type;

export const HandoffCapsule = Schema.Struct({
  id: Schema.String,
  sourceAgent: Schema.String,
  targetAgent: Schema.String,
  threadId: Schema.String,
  goal: Schema.String,
  decisions: Schema.Array(Schema.String),
  touchedFiles: Schema.Array(Schema.String),
  memoryIds: Schema.Array(Schema.String),
  artifactPaths: Schema.Array(Schema.String),
  createdAt: Schema.String,
});
export type HandoffCapsule = typeof HandoffCapsule.Type;

export const DeviceLease = Schema.Struct({
  deviceId: Schema.String,
  resource: Schema.Literals(["screen", "browser", "shell"]),
  holderThreadId: Schema.String,
  holderAgent: Schema.String,
  acquiredAt: Schema.String,
  expiresAt: Schema.String,
});
export type DeviceLease = typeof DeviceLease.Type;

export const DEFAULT_CAPABILITY_PROFILE: CapabilityProfile = {
  id: "default",
  name: "Standard Workspace",
  enabledGroups: ["memory", "handoff", "blackboard"],
};
