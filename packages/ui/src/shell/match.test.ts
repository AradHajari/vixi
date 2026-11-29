import { describe, expect, it } from "vitest";
import { matchRoute } from "./match";

const routes = [{ path: "/app" }, { path: "/app/work/spaces/:id" }, { path: "/app/work/admin" }, { path: "/app/work/admin/:section" }, { path: "/app/learn/*rest" }, { path: "/signin" }];
describe("matchRoute", () => {
  it("matches exact paths and ignores a trailing slash", () => {
    expect(matchRoute(routes, "/app")?.route.path).toBe("/app");
    expect(matchRoute(routes, "/app/")?.route.path).toBe("/app");
  });
  it("reads params", () => {
    expect(matchRoute(routes, "/app/work/spaces/a%20b")?.params).toEqual({ id: "a b" });
    expect(matchRoute(routes, "/app/work/admin/billing")?.params).toEqual({ section: "billing" });
  });
  it("prefers the longer exact route, takes splats, and rejects extra segments", () => {
    expect(matchRoute(routes, "/app/work/admin")?.route.path).toBe("/app/work/admin");
    expect(matchRoute(routes, "/app/learn/decks/1")?.params).toEqual({ rest: "decks/1" });
    expect(matchRoute(routes, "/app/extra")).toBeNull();
    expect(matchRoute(routes, "/nope")).toBeNull();
  });
});
