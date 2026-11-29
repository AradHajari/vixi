// Static inspection of a GraphQL document before it is sent: one operation, bounded size, no subscriptions (docs/SHOPIFY.md).
import {
  Kind, parse, valueFromASTUntyped, visit,
  type DocumentNode, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode,
} from "graphql";
import type { ShopifyLimits, TopLevelCall } from "./types";

export const MAX_DEPTH = 25;
export const MAX_ALIASES = 100;
export const MAX_FRAGMENTS = 100;
export const MAX_FIELDS = 5000;

export type OperationErrorCode = "GRAPHQL_PARSE" | "DOCUMENT_LIMIT" | "VARIABLES_LIMIT";
export function opError(code: OperationErrorCode, message: string): Error & { code: OperationErrorCode } {
  return Object.assign(new Error(message), { code });
}

export interface InspectedOperation {
  ast: DocumentNode;
  operation: OperationDefinitionNode;
  operationType: "query" | "mutation";
  operationName: string | null;
  topLevelFields: string[];
}

function fragmentMap(ast: DocumentNode): Map<string, FragmentDefinitionNode> {
  const m = new Map<string, FragmentDefinitionNode>();
  for (const d of ast.definitions) if (d.kind === Kind.FRAGMENT_DEFINITION) m.set(d.name.value, d);
  return m;
}

function depthOf(set: SelectionSetNode, frags: Map<string, FragmentDefinitionNode>, seen: string[]): number {
  let max = 0;
  for (const s of set.selections) {
    let d = 0;
    if (s.kind === Kind.FIELD) d = 1 + (s.selectionSet ? depthOf(s.selectionSet, frags, seen) : 0);
    else if (s.kind === Kind.INLINE_FRAGMENT) d = depthOf(s.selectionSet, frags, seen);
    else {
      const f = frags.get(s.name.value);
      if (f && !seen.includes(f.name.value)) d = depthOf(f.selectionSet, frags, [...seen, f.name.value]);
    }
    if (d > max) max = d;
    if (max > MAX_DEPTH + 1) return max; // enough to reject; also bounds cyclic blowup
  }
  return max;
}

/** True when the document asks for `__schema` / `__type` (not `__typename`). */
export function hasIntrospection(ast: DocumentNode): boolean {
  let found = false;
  visit(ast, { Field(n) { if (n.name.value === "__schema" || n.name.value === "__type") found = true; } });
  return found;
}

export function inspectOperation(
  document: string, variables: unknown, operationName: string | null | undefined, limits: ShopifyLimits,
): InspectedOperation {
  if (Buffer.byteLength(document, "utf8") > limits.maxDocumentBytes) throw opError("DOCUMENT_LIMIT", `Document exceeds ${limits.maxDocumentBytes} bytes.`);
  if (variables != null) {
    if (typeof variables !== "object" || Array.isArray(variables)) throw opError("VARIABLES_LIMIT", "variables must be a JSON object.");
    if (Buffer.byteLength(JSON.stringify(variables), "utf8") > limits.maxVariablesBytes) throw opError("VARIABLES_LIMIT", `variables exceed ${limits.maxVariablesBytes} bytes.`);
  }
  let ast: DocumentNode;
  try { ast = parse(document, { noLocation: true }); }
  catch (e) { throw opError("GRAPHQL_PARSE", `GraphQL syntax error: ${(e as Error).message}`); }

  const ops = ast.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  if (!ops.length) throw opError("GRAPHQL_PARSE", "Document has no operation.");
  if (ops.some((o) => o.operation === "subscription")) throw opError("GRAPHQL_PARSE", "Subscriptions are not supported.");
  // Introspection is refused here (the model has the Shopify Dev MCP for schema questions): it dumps the whole API surface
  // at full cost and tells nothing about the store.
  if (hasIntrospection(ast)) throw opError("GRAPHQL_PARSE", "Introspection (__schema / __type) is not available here. Use the Shopify Dev MCP introspect tool for types and fields.");
  let operation: OperationDefinitionNode;
  if (operationName) {
    const f = ops.find((o) => o.name?.value === operationName);
    if (!f) throw opError("GRAPHQL_PARSE", `Operation "${operationName}" not found in the document.`);
    operation = f;
  } else if (ops.length > 1) {
    throw opError("GRAPHQL_PARSE", "Document has multiple operations; pass operation_name.");
  } else operation = ops[0]!;

  const frags = fragmentMap(ast);
  if (frags.size > MAX_FRAGMENTS) throw opError("DOCUMENT_LIMIT", `Too many fragments (max ${MAX_FRAGMENTS}).`);
  let aliases = 0, fields = 0;
  visit(ast, { Field(n) { fields++; if (n.alias) aliases++; } });
  if (aliases > MAX_ALIASES) throw opError("DOCUMENT_LIMIT", `Too many aliases (max ${MAX_ALIASES}).`);
  if (fields > MAX_FIELDS) throw opError("DOCUMENT_LIMIT", `Too many fields (max ${MAX_FIELDS}).`);
  if (depthOf(operation.selectionSet, frags, []) > MAX_DEPTH) throw opError("DOCUMENT_LIMIT", `Selection depth exceeds ${MAX_DEPTH}.`);

  const calls = topLevelCalls(ast, operation, variables);
  return { ast, operation, operationType: operation.operation as "query" | "mutation", operationName: operation.name?.value ?? null, topLevelFields: calls.map((c) => c.field) };
}

/** Root fields of the operation (fragments flattened) with arguments resolved against `variables` and variable defaults. */
export function topLevelCalls(ast: DocumentNode, operation: OperationDefinitionNode, variables: unknown): TopLevelCall[] {
  const frags = fragmentMap(ast);
  const vars: Record<string, unknown> = {};
  for (const d of operation.variableDefinitions ?? []) if (d.defaultValue) vars[d.variable.name.value] = valueFromASTUntyped(d.defaultValue);
  if (variables && typeof variables === "object") Object.assign(vars, variables);
  const out: TopLevelCall[] = [];
  const walk = (set: SelectionSetNode, seen: string[]) => {
    for (const s of set.selections) {
      if (s.kind === Kind.FIELD) {
        if (s.name.value.startsWith("__")) continue;
        const args: Record<string, unknown> = {};
        for (const a of s.arguments ?? []) args[a.name.value] = valueFromASTUntyped(a.value, vars as never);
        out.push({ field: s.name.value, alias: s.alias?.value ?? s.name.value, args });
      } else if (s.kind === Kind.INLINE_FRAGMENT) walk(s.selectionSet, seen);
      else {
        const f = frags.get(s.name.value);
        if (f && !seen.includes(f.name.value)) walk(f.selectionSet, [...seen, f.name.value]);
      }
    }
  };
  walk(operation.selectionSet, []);
  return out;
}
