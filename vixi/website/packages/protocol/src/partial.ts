// PATCH bodies: like zod 3's `.partial()`, an absent field stays absent. zod 4's `.partial()` keeps each field's `.default()`
// and fills it in, so a patch of one field would silently reset every defaulted field to its default.
import { z } from "zod";

type Unwrap<T> = T extends z.ZodDefault<infer I> ? I : T extends z.ZodPrefault<infer I> ? I : T;

export function partialPatch<S extends z.ZodObject<z.ZodRawShape>>(schema: S): z.ZodObject<{ [K in keyof S["shape"]]: z.ZodOptional<Unwrap<S["shape"][K]>> }> {
  const out: Record<string, z.ZodType> = {};
  for (const [k, field] of Object.entries(schema.shape)) {
    let f = field as z.ZodType;
    while (f instanceof z.ZodDefault || f instanceof z.ZodPrefault) f = (f as z.ZodDefault<z.ZodType>).def.innerType as z.ZodType;
    out[k] = f.optional();
  }
  return z.object(out) as never;
}
