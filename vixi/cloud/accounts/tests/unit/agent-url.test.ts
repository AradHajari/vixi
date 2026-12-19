import { describe, expect, it } from "vitest";
import {
  agentCallbackUrl,
  agentRedirectPattern,
  agentUrl,
  isValidSlug,
  parseAgentsOrigin,
  slugFromAgentCallback,
} from "@/lib/agent-url";

const prod = parseAgentsOrigin("https://agents.tavix.dev");
const dev = parseAgentsOrigin("https://agents.localhost:8443");

describe("agent urls", () => {
  it("builds urls and the redirect pattern", () => {
    expect(agentUrl("k3j9x2ab", prod)).toBe("https://k3j9x2ab.agents.tavix.dev");
    expect(agentCallbackUrl("k3j9x2ab", dev)).toBe("https://k3j9x2ab.agents.localhost:8443/auth/callback");
    expect(agentRedirectPattern(prod)).toBe("https://*.agents.tavix.dev/auth/callback");
    expect(agentRedirectPattern(dev)).toBe("https://*.agents.localhost:8443/auth/callback");
  });

  it("validates slugs", () => {
    expect(isValidSlug("a1b2c3d4e5")).toBe(true);
    expect(isValidSlug("-bad")).toBe(false);
    expect(isValidSlug("UPPER")).toBe(false);
    expect(isValidSlug("a")).toBe(false);
    expect(() => agentUrl("evil.com/x", prod)).toThrow("Invalid slug");
  });

  it("rejects agents origins with a path", () => {
    expect(() => parseAgentsOrigin("https://agents.tavix.dev/x")).toThrow("must be bare");
    expect(() => parseAgentsOrigin("ftp://agents.tavix.dev")).toThrow("Bad agents origin");
  });

  it("parses exact agent callbacks", () => {
    expect(slugFromAgentCallback("https://abc123xyz.agents.tavix.dev/auth/callback", prod)).toBe("abc123xyz");
    expect(slugFromAgentCallback("https://abc123xyz.agents.localhost:8443/auth/callback", dev)).toBe("abc123xyz");
  });

  it.each([
    "http://abc123xyz.agents.tavix.dev/auth/callback", // scheme
    "https://abc123xyz.agents.tavix.dev:444/auth/callback", // port
    "https://a.b.agents.tavix.dev/auth/callback", // two labels
    "https://abc123xyz.agents.tavix.dev/auth/callback?x=1", // query
    "https://abc123xyz.agents.tavix.dev/auth/callback#f", // fragment
    "https://u:p@abc123xyz.agents.tavix.dev/auth/callback", // credentials
    "https://abc123xyz.agents.tavix.dev/other", // path
    "https://abc123xyz.agents.tavix.dev.evil.com/auth/callback", // suffix attack
    "https://agents.tavix.dev/auth/callback", // no slug
    "not a url",
  ])("refuses %s", (bad) => {
    expect(slugFromAgentCallback(bad, prod)).toBeNull();
  });
});
