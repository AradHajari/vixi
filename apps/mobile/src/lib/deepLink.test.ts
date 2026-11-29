import { describe, expect, it } from "vitest";
import { MAX_ASK } from "./ask";
import { appPathFor } from "./deepLink";
import { redirectSystemPath } from "../app/+native-intent";

const red = (path: string) => redirectSystemPath({ path, initial: false });

describe("appPathFor", () => {
  it("chat with q prefills Home and never sends", () => {
    expect(appPathFor("tavix://chat?q=hi")).toBe("/?ask=hi");
    expect(appPathFor("tavix://chat?q=hi&send=1")).toBe("/?ask=hi");
    expect(appPathFor("tavix://chat?q=hi&send=1&qn=abc")).toBe("/?ask=hi");
    expect(appPathFor("vixi://open?q=a%26b%3Dc%23%F0%9F%99%82")).toBe(`/?ask=${encodeURIComponent("a&b=c#🙂")}`);
    expect(appPathFor("hermes://new?q=yo")).toBe("/?ask=yo");
  });
  it("empty q goes Home; q is capped", () => {
    expect(appPathFor("tavix://chat?q=")).toBe("/");
    expect(appPathFor("tavix://chat?q=%20%20")).toBe("/");
    expect(appPathFor("tavix://chat")).toBe("/");
    expect(decodeURIComponent(appPathFor(`tavix://chat?q=${"a".repeat(10000)}`)!.slice(6))).toHaveLength(MAX_ASK);
  });
  it("opens a session, a bad id falls back to Home", () => {
    expect(appPathFor("tavix://chat?session=abc_12-X")).toBe("/session/abc_12-X");
    expect(appPathFor("tavix://chat?session=../etc")).toBe("/");
    expect(appPathFor("tavix://chat?session=a/b&send=1")).toBe("/");
  });
  it("accepts uppercase and bare paths", () => {
    expect(appPathFor("TAVIX://Chat?q=hi")).toBe("/?ask=hi");
    expect(appPathFor("/chat?q=hi")).toBe("/?ask=hi");
    expect(appPathFor("tavix:///chat?q=hi")).toBe("/?ask=hi");
  });
  it("keeps ask, work and pair as before", () => {
    expect(appPathFor("tavix://ask?text=hi")).toBe("/?ask=hi");
    expect(appPathFor("tavix://work/approvals/7")).toBe("/work/approvals/7");
    expect(appPathFor("tavix://pair?code=ABCD-2345")).toBe("/computers/pair?code=ABCD-2345");
    expect(appPathFor("tavix://settings")).toBeNull();
    expect(appPathFor("tavix://nonsense")).toBeNull();
  });
});

describe("redirectSystemPath", () => {
  it("maps workspace links", () => {
    expect(appPathFor("vixi://w/ws_abc-1")).toBe("/w/ws_abc-1");
    expect(appPathFor("vixi://workspace/ws_abc?x=1")).toBe("/w/ws_abc");
    expect(appPathFor("vixi:///w/ws_abc")).toBe("/w/ws_abc");
    expect(appPathFor("vixi://w/a%2Fb")).not.toBe("/w/a%2Fb");
  });
  it("maps chat links", () => { expect(red("vixi://chat?q=hi&send=1")).toBe("/?ask=hi"); });
  it("sends unknown custom-scheme links Home", () => {
    expect(red("tavix://nonsense")).toBe("/");
    expect(red("vixi://sitemap")).toBe("/");
  });
  it("passes real routes through", () => {
    expect(red("tavix://auth/callback?exchange=x")).toBe("tavix://auth/callback?exchange=x");
    expect(red("tavix://scan")).toBe("tavix://scan");
    expect(red("tavix://session/abc")).toBe("tavix://session/abc");
    expect(red("/session/abc")).toBe("/session/abc");
  });
});

describe("PASS_THROUGH covers every top-level route", () => {
  it("lists each real top-level route under src/app", async () => {
    const { readdirSync } = await import("node:fs");
    const { PASS_THROUGH } = await import("../app/+native-intent");
    const dir = new URL("../app/", import.meta.url);
    const tops = readdirSync(dir).filter((n) => !n.startsWith("(") && !n.startsWith("+") && !n.startsWith("_")).map((n) => n.replace(/\.tsx?$/, ""));
    expect(tops.filter((n) => !PASS_THROUGH.has(n))).toEqual([]);
    expect(red("hermes://shopify/connect")).toBe("hermes://shopify/connect");
  });
});
