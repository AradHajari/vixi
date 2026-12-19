import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const computerEnvironment = {
  status: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:computer:status",
    tag: WS_METHODS.computerStatus,
    staleTimeMs: 10_000,
  }),
  audit: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:computer:audit",
    tag: WS_METHODS.computerAuditTail,
    staleTimeMs: 0,
  }),
  consent: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:computer:consent",
    tag: WS_METHODS.subscribeComputerConsent,
    idleTtlMs: 30_000,
  }),
  // No idle TTL: the host captures only while subscribed, so an unwatched window stops at once.
  stream: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:computer:stream",
    tag: WS_METHODS.subscribeComputerStream,
    idleTtlMs: 0,
  }),
  updateSettings: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:computer:settings-update",
    tag: WS_METHODS.computerSettingsUpdate,
  }),
  respond: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:computer:consent-respond",
    tag: WS_METHODS.computerConsentRespond,
  }),
  stop: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:computer:stop",
    tag: WS_METHODS.computerStop,
  }),
};
