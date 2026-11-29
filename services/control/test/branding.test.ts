import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
// Hostnames (vixi.example) and scheme/ids stay until a new domain exists; everything else a person reads must say Vixi.
const strip = (s: string) => s.replace(/[\w.-]*vixi\.example/gi, "").replace(/tavix_for_work/g, "");

describe("branding: nothing a user or third-party console shows says the old names", () => {
  for (const f of ["infra/slack/work-app-manifest.yaml", "infra/teams/manifest.json", "packages/protocol/connections.json",
    "services/control/src/integrations/slack/blocks.ts", "services/control/src/integrations/teams/cards.ts", "services/control/src/integrations/gchat/cards.ts"]) {
    it(f, () => { expect(strip(read(f))).not.toMatch(/Tavix|TAVIX|Hermes|Nous Research|\bTuti\b|Auxi/); });
  }
  it("Stripe setup scripts name products, portal and webhooks Vixi AI", () => {
    const setup = read("scripts/stripe-billing-setup.ts");
    expect(setup).not.toMatch(/name: `Hermes|nickname: `Hermes|name: "Hermes"|headline: "Hermes/);
    expect(read("scripts/stripe-webhooks.ts")).toMatch(/description: `Vixi AI \$\{t\.name\}`/);
  });
  it("default statement descriptor suffix is VIXI", () => {
    expect(read("services/control/src/env.ts")).toMatch(/STRIPE_STATEMENT_SUFFIX: z\.string\(\)\.max\(10\)\.default\("VIXI"\)/);
  });
});
