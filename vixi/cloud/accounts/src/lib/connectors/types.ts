/**
 * Shapes shared by the connector broker: OAuth apps, connectors (apps the agent can use), their tools,
 * and the errors the agent's connector client understands (hermes `tools/connectors/gateway/wire.py`).
 */

/** JSON Schema for a tool's arguments: always an object schema. */
export interface InputSchema {
  type: "object";
  properties: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface JsonSchema {
  type?: "string" | "integer" | "number" | "boolean" | "array" | "object";
  description?: string;
  enum?: readonly (string | number)[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  default?: unknown;
  format?: string;
  additionalProperties?: boolean | JsonSchema;
}

/** read: no change at the provider. write: creates or changes something. destructive: deletes or cannot be undone. */
export type ToolFacet = "read" | "write" | "destructive";

/** What a tool's code gets: an authorized fetch for the account it runs as. */
export interface ToolContext {
  /** fetch with the account's bearer token, a timeout, and provider errors mapped to ConnectorError. */
  api(url: string, init?: ApiInit): Promise<Response>;
  /** `api` + JSON body decoding. */
  json<T = unknown>(url: string, init?: ApiInit): Promise<T>;
}

export interface ApiInit {
  method?: string;
  headers?: Record<string, string>;
  /** JSON-encoded unless it is a string, Uint8Array or URLSearchParams. */
  body?: unknown;
  /** Query parameters; undefined values are dropped. */
  query?: Record<string, string | number | boolean | undefined>;
}

export interface ToolDef {
  /** Wire slug, `<CONNECTOR>_<ACTION>` in capitals (the agent strips the prefix for the model). */
  slug: string;
  name: string;
  description: string;
  facet: ToolFacet;
  input: InputSchema;
  /** Extra words for search. */
  keywords?: readonly string[];
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

export interface ConnectorDef {
  slug: string;
  name: string;
  description: string;
  category: string;
  /** Key into the OAuth app registry (providers.ts). */
  provider: string;
  /** Scopes this connector asks for, on top of the provider's identity scopes. */
  scopes: readonly string[];
  /** Words a user might use for the app ("email", "inbox"). */
  keywords: readonly string[];
  tools: readonly ToolDef[];
}

/** The execute failure codes the agent knows (wire.py EXECUTE_ERROR_CODES), with their family and status. */
export const EXECUTE_ERRORS = {
  TOOL_NOT_ALLOWED: ["product", 403],
  CONNECTION_REQUIRED: ["product", 409],
  CONNECTION_EXPIRED: ["product", 409],
  ALIAS_REQUIRED: ["product", 422],
  ALIAS_UNKNOWN: ["product", 422],
  INVALID_ARGUMENTS: ["product", 422],
  TOOL_NOT_FOUND: ["product", 404],
  PROVIDER_ERROR: ["backend", 502],
  PROVIDER_RATE_LIMITED: ["backend", 429],
  PROVIDER_TIMEOUT: ["backend", 504],
  POLICY_UNAVAILABLE: ["backend", 503],
  GATEWAY_ERROR: ["backend", 500],
} as const;

export type ExecuteErrorCode = keyof typeof EXECUTE_ERRORS;

/** A failed tool call: becomes a flat `{code, message, family, ...}` body with the code's status. */
export class ConnectorError extends Error {
  constructor(
    readonly code: ExecuteErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }

  get status(): number {
    return EXECUTE_ERRORS[this.code][1];
  }

  body(): Record<string, unknown> {
    return { code: this.code, message: this.message, family: EXECUTE_ERRORS[this.code][0], ...this.extra };
  }
}

/** A provider rejected the account's credentials (revoked, expired beyond refresh). */
export class ProviderAuthError extends Error {}

/** The six-state account status the agent reads (wire.py ConnectionStatus). */
export type AccountStatus = "pending" | "active" | "failed" | "expired" | "revoked" | "inactive";
