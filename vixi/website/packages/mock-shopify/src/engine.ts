// The GraphQL pipeline: auth -> failure injection -> parse/validate -> cost/throttle -> execute -> shape the response.
import {
  execute, getNamedType, GraphQLError, isNonNullType, isEnumType, isListType, isScalarType, isObjectType, Kind, parse, validate,
  type DocumentNode, type FragmentDefinitionNode, type GraphQLOutputType, type GraphQLResolveInfo, type OperationDefinitionNode,
} from "graphql";
import { toConnection } from "./connection.js";
import { actualCost, estimateCost } from "./cost.js";
import { formatValidationError, formatVariableError } from "./errors.js";
import { accessDenied, hooks, resolvers, rootScopes, type CallLog, type Ctx, type MockCore } from "./registry.js";
import { getSchema } from "./schema.js";
import { API_VERSION, scopeGranted } from "./util.js";
import "./resolvers/index.js";

export const MAX_COST = 1000;
const DOC = "https://shopify.dev/api/usage/rate-limits";

export type HandlerResult = { status: number; headers: Record<string, string>; body: string } | { networkError: true; timeout?: boolean };

function reqId(core: MockCore): string {
  return `00000000-0000-4000-8000-${(++core.requestSeq).toString(16).padStart(12, "0")}`;
}
const json = (core: MockCore, status: number, payload: unknown, extra: Record<string, string> = {}): HandlerResult => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", "x-request-id": reqId(core), "x-shopify-api-version": API_VERSION, ...extra },
  body: JSON.stringify(payload),
});

function refill(core: MockCore): void {
  const t = core.now();
  const b = core.bucket;
  b.available = Math.min(b.max, b.available + ((t - b.at) / 1000) * b.rate);
  b.at = t;
}
const throttleStatus = (core: MockCore) => ({ maximumAvailable: core.bucket.max, currentlyAvailable: Math.floor(core.bucket.available), restoreRate: core.bucket.rate });

function lenientDefault(type: GraphQLOutputType, ctx: Ctx): unknown {
  const t = isNonNullType(type) ? type.ofType : type;
  if (isListType(t)) return [];
  if (isEnumType(t)) return t.getValues()[0]?.value ?? null;
  if (isScalarType(t)) {
    switch (t.name) {
      case "String": case "HTML": case "FormattedString": return "";
      case "Int": case "Float": return 0;
      case "Boolean": return false;
      case "ID": return "gid://shopify/Unknown/0";
      case "Money": case "Decimal": return "0.0";
      case "DateTime": return new Date(ctx.now()).toISOString();
      case "Date": return new Date(ctx.now()).toISOString().slice(0, 10);
      case "URL": return `https://${ctx.core.shop}`;
      case "JSON": return {};
      case "UnsignedInt64": case "BigInt": return "0";
      default: return "";
    }
  }
  if (isObjectType(t)) return { __typename: t.name };
  return null;
}


/** Resolves every field: custom resolver, then property of the source, with Shopify-like fallbacks. */
export function fieldResolver(src: any, args: Record<string, any>, ctx: Ctx, info: GraphQLResolveInfo): unknown {
  const parent = info.parentType.name;
  const name = info.fieldName;
  const isRoot = parent === "QueryRoot" || parent === "Mutation";
  let value: unknown;
  if (isRoot) {
    const needed = rootScopes[name];
    if (needed && !needed.some((s) => scopeGranted(ctx.scopes, s))) throw accessDenied(name, needed);
    const fn = resolvers[`${parent}.${name}`];
    if (!fn) throw new GraphQLError(`mock-shopify: ${name} is not implemented`, { extensions: { code: "NOT_IMPLEMENTED" } });
    value = fn(src, args, ctx, info);
  } else {
    const fn = resolvers[`${parent}.${name}`];
    if (fn) value = fn(src, args, ctx, info);
    else {
      value = src?.[name];
      if (typeof value === "function") value = (value as Function).call(src, args, ctx, info);
    }
  }
  const named = getNamedType(info.returnType);
  if (named.name.endsWith("Connection") && isObjectType(named)) {
    if (value === undefined) value = [];
    if (Array.isArray(value)) return toConnection(value, args, { field: name, bulk: ctx.bulk });
    return value;
  }
  if (value === undefined) {
    if (isNonNullType(info.returnType)) return lenientDefault(info.returnType, ctx);
    return null;
  }
  return value;
}

function pickOperation(doc: DocumentNode, name: string | null): { op?: OperationDefinitionNode; error?: string } {
  const ops = doc.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  if (name) {
    const op = ops.find((o) => o.name?.value === name);
    return op ? { op } : { error: `No operation named "${name}"` };
  }
  if (ops.length > 1) return { error: "An operation name is required" };
  return ops[0] ? { op: ops[0] } : { error: "No operation found in document" };
}

export interface GraphqlRequest { headers: Record<string, string | undefined>; body: string }

export function runExecution(core: MockCore, doc: DocumentNode, op: OperationDefinitionNode, variables: Record<string, unknown> | null, operationName: string | null, bulk = false) {
  const ctx: Ctx = { core, store: core.store, scopes: core.scopes, now: core.now, bulk, searchWarnings: [] };
  const result = execute({
    schema: getSchema(), document: doc, rootValue: {}, contextValue: ctx, variableValues: variables ?? undefined, operationName: operationName ?? op.name?.value,
    fieldResolver: fieldResolver as any,
  });
  return { result: result as ReturnType<typeof execute> & { data?: any; errors?: readonly GraphQLError[] }, ctx };
}

export function handleGraphql(core: MockCore, req: GraphqlRequest): HandlerResult {
  const log: CallLog = { query: "", variables: null, operationName: null, token: null, at: core.now(), status: 0, mutation: false };
  const finish = (r: HandlerResult): HandlerResult => { if ("status" in r) log.status = r.status; else log.status = 0; core.calls.push(log); return r; };

  const token = req.headers["x-shopify-access-token"] ?? null;
  log.token = token;
  let parsed: { query?: string; variables?: Record<string, unknown> | null; operationName?: string | null } | null = null;
  try { parsed = req.body ? JSON.parse(req.body) : null; } catch { parsed = null; }
  log.query = parsed?.query ?? "";
  log.variables = parsed?.variables ?? null;
  log.operationName = parsed?.operationName ?? null;
  log.mutation = /^\s*(#.*\n\s*)*mutation\b/m.test(log.query);

  if (!token || token !== core.token || core.tokenRevoked) {
    return finish(json(core, 401, { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" }, { "www-authenticate": 'Basic realm="Shopify API Authentication"' }));
  }

  // injected failures
  let afterFailure = false;
  const fi = core.failures.findIndex((f) => f.when === "any" || (f.when === "mutation") === log.mutation);
  if (fi >= 0) {
    const f = core.failures[fi]!;
    if (--f.times <= 0) core.failures.splice(fi, 1);
    switch (f.kind) {
      case "network": return finish({ networkError: true });
      case "timeout": return finish({ networkError: true, timeout: true });
      case "network_after": afterFailure = true; break;
      case "500": case "502": case "503": return finish(json(core, Number(f.kind), { errors: f.kind === "500" ? "Internal Server Error" : "Service Unavailable" }, f.kind === "503" ? { "retry-after": "1" } : {}));
      case "401": return finish(json(core, 401, { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" }));
      case "403": return finish(json(core, 403, { errors: "Forbidden" }));
      case "429": return finish(json(core, 429, { errors: "Throttled" }, { "retry-after": "2.0" }));
      case "bad_json": return finish({ status: 200, headers: { "content-type": "application/json", "x-request-id": reqId(core) }, body: "<html>bad gateway</html>" });
      case "throttled": core.forcedThrottles++; break;
    }
  }

  if (!parsed || typeof parsed.query !== "string") {
    return finish(json(core, 400, { errors: "Bad request: expected JSON body with a `query` string" }));
  }

  let doc: DocumentNode;
  try { doc = parse(parsed.query); } catch (e: any) {
    return finish(json(core, 200, { errors: [{ message: `Parse error on ${e.message}`, locations: e.locations, extensions: { code: "parseError" } }] }));
  }
  const picked = pickOperation(doc, parsed.operationName ?? null);
  if (!picked.op) return finish(json(core, 200, { errors: [{ message: picked.error }] }));
  const op = picked.op;
  log.mutation = op.operation === "mutation";
  if (op.operation === "subscription") return finish(json(core, 200, { errors: [{ message: "Subscriptions are not supported" }] }));

  const schema = getSchema();
  const verrs = validate(schema, doc);
  if (verrs.length) return finish(json(core, 200, { errors: verrs.map((e) => formatValidationError(e, doc)) }));

  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const d of doc.definitions) if (d.kind === Kind.FRAGMENT_DEFINITION) fragments[d.name.value] = d;
  const requested = estimateCost(schema, op, fragments, (parsed.variables as any) ?? {});
  refill(core);
  if (requested > MAX_COST) {
    return finish(json(core, 200, {
      errors: [{ message: `Query cost is ${requested}, which exceeds the single query max cost limit (${MAX_COST}).\n\nSee https://shopify.dev/concepts/about-apis/rate-limits for more information on how the\ncost of a query is calculated.\n\nTo query larger amounts of data with fewer limits, bulk operations should be used instead.\n`, extensions: { code: "MAX_COST_EXCEEDED", cost: requested, maxCost: MAX_COST, documentation: DOC } }],
      extensions: { cost: { requestedQueryCost: requested, actualQueryCost: null, throttleStatus: throttleStatus(core) } },
    }));
  }
  if (core.forcedThrottles > 0 || requested > core.bucket.available) {
    if (core.forcedThrottles > 0) core.forcedThrottles--;
    return finish(json(core, 200, {
      errors: [{ message: "Throttled", extensions: { code: "THROTTLED", documentation: DOC } }],
      extensions: { cost: { requestedQueryCost: requested, actualQueryCost: null, throttleStatus: throttleStatus(core) } },
    }));
  }

  const { result, ctx } = runExecution(core, doc, op, parsed.variables ?? null, parsed.operationName ?? null);
  const res: any = result;
  if (res instanceof Promise) throw new Error("mock-shopify: async execution not expected");
  const out: Record<string, unknown> = {};
  if (res.errors?.length) {
    const varErr = res.data === undefined && res.errors.every((e: GraphQLError) => /^Variable "\$/.test(e.message));
    out.errors = res.errors.map((e: GraphQLError) => {
      if (varErr) return formatVariableError(e, parsed!.variables as any);
      const j: any = e.toJSON();
      const orig: any = e.originalError;
      if (!j.extensions?.code) j.extensions = { ...(j.extensions ?? {}), code: orig && !(orig instanceof GraphQLError) ? "INTERNAL_SERVER_ERROR" : "BAD_REQUEST" };
      return j;
    });
  }
  if (res.data !== undefined) out.data = res.data;
  const mutations = op.operation === "mutation" ? op.selectionSet.selections.length : 0;
  const actual = res.data ? actualCost(res.data, mutations) : 1;
  core.bucket.available = Math.max(0, core.bucket.available - Math.min(actual, requested));
  const extensions: Record<string, unknown> = { cost: { requestedQueryCost: requested, actualQueryCost: Math.min(actual, requested), throttleStatus: throttleStatus(core) } };
  if (ctx.searchWarnings.length) extensions.search = ctx.searchWarnings;
  out.extensions = extensions;
  if (afterFailure) return finish({ networkError: true });
  return finish(json(core, 200, out));
}

hooks.runExecution = runExecution as any;
