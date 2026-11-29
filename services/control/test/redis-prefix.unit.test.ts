// BE-02 unit test: verify redisKey() and bullPrefix() namespace with CHANNEL_PREFIX and no unprefixed Redis keys
// remain across services/control/src.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { bullPrefix, redisKey } from "../src/lib/redis";

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

describe("BE-02 redisKey / bullPrefix namespacing", () => {
  it("prefixes keys and BullMQ queue namespaces with CHANNEL_PREFIX", () => {
    expect(redisKey("login-fail", "a@b.com")).toBe(`${CHANNEL_PREFIX}:login-fail:a@b.com`);
    expect(redisKey("approval", "sig", "abc")).toBe(`${CHANNEL_PREFIX}:approval:sig:abc`);
    expect(bullPrefix()).toBe(`${CHANNEL_PREFIX}-bull`);
  });

  it("has no hardcoded 'tavix:bull' or unprefixed literal Redis keys in control/src", () => {
    const srcRoot = join(import.meta.dirname, "../src");
    const offenders: string[] = [];
    const forbidden = [
      /"tavix:bull"/,
      /`login-fail:/,
      /`webauthn:(stepup|reg|signin):/,
      /`reauth:recent:/,
      /`approval:(pk|sig|used):/,
      /`starters:(v1|lock):/,
      /`geo:(slot|c|u):/,
      /`edu:(judge|lms:sync):/,
      /`sso:saml:(req|used):/,
      /`chat:(fb|ans):/,
      /`gchat:msg:/,
      /`teams:(state|act):/,
      /`slack:(state|evt|fb|idem|ans|recent):/,
      /`meetings:wh:/,
      /`mail:(in|rl):/,
      /"morning-brief:backfill:v1"/,
      /`hermes:(feedback:rl|session-notice|node-approval-notice|ws-user-choice):/,
    ];
    for (const file of walk(srcRoot)) {
      const text = readFileSync(file, "utf8");
      for (const rx of forbidden) {
        if (rx.test(text)) offenders.push(`${file} matched ${rx}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
