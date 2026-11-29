// Query-cost model (simplified Shopify rules): scalars 0, objects 1, connections 2 + first * child, mutations 10.
import { getNamedType, isCompositeType, isListType, isNonNullType, Kind, type FragmentDefinitionNode, type GraphQLCompositeType, type GraphQLSchema, type OperationDefinitionNode, type SelectionSetNode, getArgumentValues, type GraphQLField } from "graphql";

const WRAPPER_FIELDS = new Set(["edges", "node", "nodes", "pageInfo"]);

export function estimateCost(schema: GraphQLSchema, op: OperationDefinitionNode, fragments: Record<string, FragmentDefinitionNode>, variables: Record<string, unknown>): number {
  const root = op.operation === "mutation" ? schema.getMutationType()! : schema.getQueryType()!;
  const walk = (sel: SelectionSetNode, parent: GraphQLCompositeType, depth: number): number => {
    if (depth > 30) return 0;
    let total = 0;
    for (const s of sel.selections) {
      if (s.kind === Kind.INLINE_FRAGMENT) {
        const t = s.typeCondition ? (schema.getType(s.typeCondition.name.value) as GraphQLCompositeType) : parent;
        total += walk(s.selectionSet, isCompositeType(t) ? t : parent, depth + 1);
        continue;
      }
      if (s.kind === Kind.FRAGMENT_SPREAD) {
        const f = fragments[s.name.value];
        if (f) total += walk(f.selectionSet, schema.getType(f.typeCondition.name.value) as GraphQLCompositeType, depth + 1);
        continue;
      }
      const name = s.name.value;
      if (name.startsWith("__")) continue;
      const fields = "getFields" in parent ? (parent as any).getFields() : {};
      const def: GraphQLField<any, any> | undefined = fields[name];
      if (!def) continue;
      const named = getNamedType(def.type);
      if (!isCompositeType(named) || !s.selectionSet) continue;
      let args: Record<string, any> = {};
      try { args = getArgumentValues(def, s, variables); } catch { /* ignore */ }
      const isConn = named.name.endsWith("Connection");
      const isWrapper = WRAPPER_FIELDS.has(name);
      const children = walk(s.selectionSet, named, depth + 1);
      if (isWrapper) { total += children; continue; }
      if (isConn) {
        const n = Math.min(250, args.first ?? args.last ?? 10);
        total += 2 + n * (1 + children);
      } else if (isListType(isNonNullType(def.type) ? def.type.ofType : def.type)) {
        total += 1 + children * 3;
      } else {
        total += 1 + children;
      }
    }
    return total;
  };
  const base = walk(op.selectionSet, root, 0);
  const mutations = op.operation === "mutation" ? op.selectionSet.selections.filter((s) => s.kind === Kind.FIELD).length * 10 : 0;
  return Math.max(1, Math.ceil(base) + mutations);
}

/** Actual cost: objects present in the response data (connections count their returned nodes only). */
export function actualCost(data: unknown, mutations: number): number {
  let n = 0;
  const seen = (v: unknown, depth: number): void => {
    if (depth > 40 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) seen(x, depth + 1); return; }
    if (typeof v === "object") {
      const o = v as Record<string, unknown>;
      if ("edges" in o || "nodes" in o) n += 2;
      else if (!("cursor" in o) && !("hasNextPage" in o) && !("shopMoney" in o) && !("amount" in o)) n += 1;
      for (const k of Object.keys(o)) seen(o[k], depth + 1);
    }
  };
  seen(data, 0);
  return Math.max(1, n - 1 + mutations * 10);
}
