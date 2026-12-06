import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ROUTES } from "@vixi/ui/shell/routes";

/** Every page under app/app/** (the web app) must exist in the shell's route table, and the other way round. */
function pages(dir: string, prefix: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) pages(p, `${prefix}/${f.replace(/^\[\.\.\.(.+)\]$/, "*$1").replace(/^\[(.+)\]$/, ":$1")}`, out);
    else if (f === "page.tsx") out.push(prefix || "/");
  }
  return out;
}

describe("shell route table", () => {
  it("matches the Next.js pages under app/app", () => {
    const web = pages(join(__dirname, "../app/app"), "/app").sort();
    const shell = APP_ROUTES.map((r) => r.path).sort();
    expect(shell).toEqual(web);
  });
});
