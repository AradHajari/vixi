import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The crash screen is also apps/website/app/global-error.tsx, which Next puts in every route's client manifest, marketing
// pages included. Its static import graph must not reach the client or protocol barrels (the whole client, the protocol
// schemas and zod: ~350 KB raw on the home page). Type-only imports and dynamic import() are fine.
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function staticImports(file: string): string[] {
  const code = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm)) if (!m[1]) out.push(m[2]!);
  return out;
}

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const f of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (existsSync(f) && /\.tsx?$/.test(f)) return f;
  return null;
}

function reach(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const todo = [entry];
  while (todo.length) {
    const f = todo.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    for (const spec of staticImports(f)) {
      if (spec.startsWith(".")) { const r = resolveLocal(f, spec); if (r) todo.push(r); } else packages.add(spec);
    }
  }
  return { files, packages };
}

describe("website crash page bundle", () => {
  it("the crash screen's static imports stay off the @hermes/client and @hermes/protocol barrels", () => {
    const { files, packages } = reach(resolve(SRC, "components/screen-boundary.tsx"));
    expect([...files].some((f) => f.endsWith("lib/crash-report.ts"))).toBe(true);
    expect([...packages].filter((p) => p === "@hermes/client" || p === "@hermes/protocol" || p === "zod")).toEqual([]);
    expect([...files].some((f) => f.endsWith("lib/hermes.ts"))).toBe(false);
  });

  it("lib/format (shared by the site's nav and the app) stays off the barrels too", () => {
    const { packages } = reach(resolve(SRC, "lib/format.ts"));
    expect([...packages].filter((p) => p === "@hermes/client" || p === "@hermes/protocol" || p === "zod")).toEqual([]);
  });
});
