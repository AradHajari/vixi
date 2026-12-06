import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { appHostRedirect, requestHost } from "./app-host";
import { proxy } from "@/proxy";

describe("app host root", () => {
  it("sends the app hosts' root and locale roots to the web app", () => {
    expect(appHostRedirect("app.tavix.dev", "/")).toBe("/app");
    expect(appHostRedirect("app-staging.tavix.dev", "/")).toBe("/app");
    expect(appHostRedirect("app.tavix.dev", "/en")).toBe("/app");
    expect(appHostRedirect("app.tavix.dev", "/fr/")).toBe("/app?lang=fr");
    expect(appHostRedirect("app.tavix.dev", "/pt-br")).toBe("/app?lang=pt-BR");
  });

  it("leaves other hosts and paths alone", () => {
    expect(appHostRedirect("tavix.dev", "/")).toBeNull();
    expect(appHostRedirect("www-staging.tavix.dev", "/")).toBeNull();
    expect(appHostRedirect("app.tavix.dev.evil.com", "/")).toBeNull();
    expect(appHostRedirect("app.tavix.dev", "/pricing")).toBeNull();
    expect(appHostRedirect("app.tavix.dev", "/fr/pricing")).toBeNull();
    expect(appHostRedirect("app.tavix.dev", "/app")).toBeNull();
  });

  it("reads the forwarded host first, without port or case", () => {
    expect(requestHost("App.Tavix.dev:443", "web:3000")).toBe("app.tavix.dev");
    expect(requestHost(null, "app-staging.tavix.dev")).toBe("app-staging.tavix.dev");
    expect(requestHost(null, null)).toBe("");
  });

  it("the proxy answers 308 Location /app on app.tavix.dev/ and still serves the home elsewhere", () => {
    const res = proxy(new NextRequest("https://app.tavix.dev/", { headers: { host: "app.tavix.dev" } }));
    expect(res.status).toBe(308);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/app");
    const fr = proxy(new NextRequest("https://app-staging.tavix.dev/fr", { headers: { host: "app-staging.tavix.dev" } }));
    expect(fr.status).toBe(308);
    expect(new URL(fr.headers.get("location")!).search).toBe("?lang=fr");
    const q = proxy(new NextRequest("https://app.tavix.dev/ja?utm_source=x&lang=fr", { headers: { host: "app.tavix.dev" } }));
    const qs = new URL(q.headers.get("location")!).searchParams;
    expect(qs.get("lang")).toBe("ja");
    expect(qs.get("utm_source")).toBe("x");
    const keep = proxy(new NextRequest("https://app.tavix.dev/?lang=ar", { headers: { host: "app.tavix.dev" } }));
    expect(new URL(keep.headers.get("location")!).search).toBe("?lang=ar");
    const site = proxy(new NextRequest("https://tavix.dev/", { headers: { host: "tavix.dev" } }));
    expect(site.status).not.toBe(308);
    expect(site.headers.get("location")).toBeNull();
  });
});
