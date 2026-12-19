import * as Schema from "effect/Schema";

export const HermesRuntimeMode = Schema.Literals(["local-acp", "vixi-cloud"]);
export type HermesRuntimeMode = typeof HermesRuntimeMode.Type;

export const HermesProviderConfig = Schema.Struct({
  mode: HermesRuntimeMode,
  binaryPath: Schema.optional(Schema.String),
  cloudAgentUrl: Schema.optional(Schema.String),
  defaultModel: Schema.optional(Schema.String),
});
export type HermesProviderConfig = typeof HermesProviderConfig.Type;

export const DEFAULT_HERMES_ACP_CANDIDATES = ["vixi-acp", "hermes-acp"] as const;
