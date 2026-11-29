// Shopify-shaped errors for validation / variable coercion failures.
import { Kind, type ASTNode, type DocumentNode, type GraphQLError } from "graphql";

function pathTo(doc: DocumentNode, target: ASTNode | undefined): string[] {
  if (!target) return [];
  const found: string[][] = [];
  const walk = (node: any, path: string[]): void => {
    if (found.length) return;
    if (!node || typeof node !== "object") return;
    let next = path;
    if (node.kind === Kind.OPERATION_DEFINITION) next = [node.operation];
    else if (node.kind === Kind.FIELD) next = [...path, node.alias?.value ?? node.name.value];
    if (node === target) { found.push(next); return; }
    for (const key of ["definitions", "selectionSet", "selections", "arguments", "variableDefinitions", "value", "values", "fields"]) {
      const c = node[key];
      if (Array.isArray(c)) c.forEach((x) => walk(x, next));
      else if (c) walk(c, next);
    }
  };
  walk(doc, []);
  const p = found[0] ?? [];
  // target itself is a Field: its own name is already the last element; arguments are attributed to their field
  return p;
}

export interface ShopifyError { message: string; locations?: unknown; path?: unknown; extensions: Record<string, unknown> }

export function formatValidationError(e: GraphQLError, doc: DocumentNode): ShopifyError {
  const msg = e.message;
  const node = e.nodes?.[0];
  const locations = e.locations;
  const path = pathTo(doc, node);
  let m: RegExpExecArray | null;
  if ((m = /^Cannot query field "(.+?)" on type "(.+?)"/.exec(msg))) {
    return { message: `Field '${m[1]}' doesn't exist on type '${m[2]}'`, locations, path, extensions: { code: "undefinedField", typeName: m[2], fieldName: m[1] } };
  }
  if ((m = /^Unknown argument "(.+?)" on field "(.+?)\.(.+?)"/.exec(msg))) {
    return { message: `Field '${m[3]}' doesn't accept argument '${m[1]}'`, locations, path: [...path, m[1]!].slice(0, -0 || undefined), extensions: { code: "argumentNotAccepted", name: m[3], typeName: m[2], argumentName: m[1] } };
  }
  if ((m = /^Field "(.+?)" argument "(.+?)" of type "(.+?)" is required/.exec(msg))) {
    return { message: `Field '${m[1]}' is missing required arguments: ${m[2]}`, locations, path, extensions: { code: "missingRequiredArguments", className: "Field", name: m[1], arguments: m[2] } };
  }
  if ((m = /^Variable "\$(.+?)" of type "(.+?)" used in position expecting type "(.+?)"/.exec(msg))) {
    return { message: `Nullability mismatch on variable $${m[1]} and argument (${m[2]} / ${m[3]})`, locations, path, extensions: { code: "variableMismatch", variableName: m[1], typeName: m[2], argumentName: "", errorMessage: `Type mismatch: ${m[2]} vs ${m[3]}` } };
  }
  if ((m = /^Variable "\$(.+?)" is never used in operation "?(.*?)"?\./.exec(msg)) || (m = /^Variable "\$(.+?)" is never used\./.exec(msg))) {
    return { message: `Variable $${m[1]} is declared by ${m[2] || "anonymous operation"} but not used`, locations, path, extensions: { code: "variableNotUsed", variableName: m[1] } };
  }
  if ((m = /^Variable "\$(.+?)" is not defined/.exec(msg))) {
    return { message: `Variable $${m[1]} is used by anonymous operation but not declared`, locations, path, extensions: { code: "variableNotDefined", variableName: m[1] } };
  }
  if ((m = /^Field "(.+?)" of type "(.+?)" must have a selection of subfields/.exec(msg))) {
    return { message: `Field must have selections (field '${m[1]}' returns ${m[2]} but has no selections. Did you mean '${m[1]} { ... }'?)`, locations, path, extensions: { code: "selectionMismatch", nodeName: m[1], typeName: m[2] } };
  }
  if ((m = /^Field "(.+?)" must not have a selection since type "(.+?)" has no subfields/.exec(msg))) {
    return { message: `Selections can't be made on scalars (field '${m[1]}' returns ${m[2]} but has selections)`, locations, path, extensions: { code: "selectionMismatch", nodeName: m[1], typeName: m[2] } };
  }
  if ((m = /^Unknown type "(.+?)"/.exec(msg))) {
    return { message: `${m[1]} isn't a defined input type`, locations, path, extensions: { code: "variableRequiresValidType", typeName: m[1] } };
  }
  if ((m = /^Unknown fragment "(.+?)"/.exec(msg))) {
    return { message: `Fragment ${m[1]} was used, but not defined`, locations, path, extensions: { code: "undefinedFragment", fragmentName: m[1] } };
  }
  if ((m = /^Fragment "(.+?)" cannot be spread here as objects of type "(.+?)" can never be of type "(.+?)"/.exec(msg))) {
    return { message: `Fragment on ${m[3]} can't be spread inside ${m[2]}`, locations, path, extensions: { code: "invalidFragmentSpread" } };
  }
  if ((m = /^(?:Expected value of type|String cannot represent|Int cannot represent|Boolean cannot represent|Value ".*" does not exist in)/.exec(msg))) {
    return { message: msg, locations, path, extensions: { code: "argumentLiteralsIncompatible", typeName: "Argument", errorMessage: msg } };
  }
  return { message: msg, locations, path, extensions: { code: "invalid" } };
}

/** graphql-js variable coercion error -> Shopify INVALID_VARIABLE. */
export function formatVariableError(e: GraphQLError, variables: Record<string, any> | null): ShopifyError {
  const req = /^Variable "\$(.+?)" of required type "(.+?)" was not provided/.exec(e.message);
  if (req) return { message: `Variable $${req[1]} of type ${req[2]} was provided invalid value`, locations: e.locations, extensions: { code: "INVALID_VARIABLE", value: null, problems: [{ path: [], explanation: "Expected value to not be null" }] } };
  const m = /^Variable "\$(.+?)" got invalid value (.*?)(?: at "(.+?)")?; (.*)$/s.exec(e.message);
  if (!m) return { message: e.message, locations: e.locations, extensions: { code: "INVALID_VARIABLE" } };
  const [, name, rawValue, at, explanation] = m;
  const segs = at ? at.replace(/^variables\./, "").split(/\.|\[(\d+)\]/).filter(Boolean) : [];
  const sub = segs.slice(1);
  const value = variables?.[name!];
  const expl = (explanation ?? "").replace(/^Expected non-nullable type "(.+?)" not to be null\.?/, "Expected value to not be null").replace(/Field "(.+?)" of required type "(.+?)" was not provided\.?/, "Expected value to not be null");
  const target = sub.length ? ` for ${sub.join(".")}` : "";
  return {
    message: `Variable $${name} of type ${typeOfVar(e)} was provided invalid value${target} (${expl.replace(/\.$/, "")})`,
    locations: e.locations,
    extensions: { code: "INVALID_VARIABLE", value, problems: [{ path: sub.map((s) => (/^\d+$/.test(s) ? Number(s) : s)), explanation: expl.replace(/\.$/, "") }], _raw: rawValue },
  };
}
function typeOfVar(e: GraphQLError): string {
  const n: any = e.nodes?.[0];
  const t = n?.type;
  const render = (x: any): string => !x ? "" : x.kind === Kind.NON_NULL_TYPE ? `${render(x.type)}!` : x.kind === Kind.LIST_TYPE ? `[${render(x.type)}]` : x.name.value;
  return render(t) || "Unknown";
}
