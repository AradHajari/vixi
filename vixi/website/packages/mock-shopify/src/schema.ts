// Loads the real Admin 2026-04 SDL once and builds an executable schema over it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, isAbstractType, isEnumType, type GraphQLSchema } from "graphql";

let cached: GraphQLSchema | null = null;

function sdlPath(): string {
  try {
    return createRequire(import.meta.url).resolve("@hermes/shopify-schema/admin-2026-04.graphql");
  } catch {
    return join(dirname(fileURLToPath(import.meta.url)), "../../shopify-schema/admin-2026-04.graphql");
  }
}

export function getSchema(): GraphQLSchema {
  if (cached) return cached;
  const schema = buildSchema(readFileSync(sdlPath(), "utf8"), { assumeValidSDL: true });
  for (const t of Object.values(schema.getTypeMap())) {
    if (isAbstractType(t)) (t as any).resolveType = (v: any) => v?.__typename;
    if (isEnumType(t) && !t.name.startsWith("__")) {
      // Be lenient about enum values the mock invents (e.g. userError codes): fall back to INVALID / the first value.
      // MOCK_SHOPIFY_STRICT_ENUMS=1 makes them fail loudly instead (used by the test-suite).
      const known = new Set(t.getValues().map((v) => v.value));
      const original = t.serialize.bind(t);
      (t as any).serialize = (v: unknown) => {
        if (known.has(v)) return original(v);
        if (process.env.MOCK_SHOPIFY_STRICT_ENUMS === "1") return original(v);
        return known.has("INVALID") ? "INVALID" : t.getValues()[0]!.value;
      };
    }
  }
  cached = schema;
  return schema;
}
