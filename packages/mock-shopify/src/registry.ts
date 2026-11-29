// Shared registry: resolver tables, root scope requirements, execution context.
import { GraphQLError, type GraphQLResolveInfo } from "graphql";
import type { MockStore } from "./store.js";
import type { Rec } from "./util.js";

export interface CallLog { query: string; variables: Record<string, unknown> | null; operationName: string | null; token: string | null; at: number; status: number; mutation: boolean }

export type FailureKind = "network" | "network_after" | "500" | "502" | "503" | "401" | "403" | "429" | "throttled" | "bad_json" | "timeout";
export interface Failure { kind: FailureKind; when: "any" | "query" | "mutation"; times: number }

/** Mutable server-side state shared by the fetch handler, the HTTP server and resolvers. */
export interface MockCore {
  shop: string;
  baseUrl: string;
  token: string;
  tokenRevoked: boolean;
  scopes: Set<string>;
  store: MockStore;
  now: () => number;
  calls: CallLog[];
  failures: Failure[];
  forcedThrottles: number;
  bucket: { available: number; at: number; max: number; rate: number };
  bulkPolls: number;
  requestSeq: number;
  oauth: { clientId?: string; clientSecret?: string; usedCodes: Set<string> };
}

export interface Ctx {
  core: MockCore;
  store: MockStore;
  scopes: Set<string>;
  now: () => number;
  /** executing a bulk operation: connections are unpaginated */
  bulk: boolean;
  searchWarnings: Array<{ path: string[]; query: string; parsed: { field: string; match_all: string }; warnings: Array<{ field: string; message: string }> }>;
}

export type FR = (src: any, args: Rec, ctx: Ctx, info: GraphQLResolveInfo) => any;

export const resolvers: Record<string, FR> = {};
/** Root field -> any-of scopes. Missing entry = no scope needed. */
export const rootScopes: Record<string, string[]> = {};

/** Late-bound hooks (set by resolver modules) to avoid import cycles. */
export const hooks: { bulkAdvance?: (ctx: Ctx, id: string) => Rec | null; runExecution?: (core: MockCore, doc: any, op: any, variables: any, name: string | null, bulk: boolean) => { result: any; ctx: Ctx } } = {};

export function accessDenied(field: string, needed: string[]): GraphQLError {
  const req = `\`${needed[0]}\` access scope.`;
  return new GraphQLError(`Access denied for ${field} field. Required access: ${req}`, {
    extensions: { code: "ACCESS_DENIED", documentation: "https://shopify.dev/api/usage/access-scopes", requiredAccess: req },
  });
}

export const Q =(name: string, fn: FR, scopes?: string[]) => { resolvers[`QueryRoot.${name}`] = fn; if (scopes) rootScopes[name] = scopes; };
export const M = (name: string, fn: FR, scopes?: string[]) => { resolvers[`Mutation.${name}`] = fn; if (scopes) rootScopes[name] = scopes; };
export const R = (typeField: string, fn: FR) => { resolvers[typeField] = fn; };
