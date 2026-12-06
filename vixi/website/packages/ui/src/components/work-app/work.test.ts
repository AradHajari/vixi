import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, UPLOAD_EXTENSIONS } from "@hermes/protocol";
import type { Source, Space } from "@hermes/client";
import { validateSso } from "./admin/sso";
import { exposureTargets } from "./exposure-targets";
import { ago, initials, money, pct, plural, until } from "./kit";
import { assignableSpaces, invitePreflight, peopleFromShortage, planLocked, seatsToBuy } from "./work-data";
import { UPLOAD_ACCEPT, addUploads } from "./upload";

describe("work-app formatting", () => {
  const now = Date.parse("2026-10-17T12:00:00Z");
  it("relative times", () => {
    expect(ago("2026-10-17T11:59:40Z", now)).toBe("just now");
    expect(ago("2026-10-17T11:30:00Z", now)).toBe("30 min ago");
    expect(ago("2026-10-16T12:00:00Z", now)).toBe("yesterday");
    expect(ago(null, now)).toBe("never");
    expect(until("2026-10-20T12:00:00Z", now)).toBe("in 3 days");
  });
  it("money, percent, plural, initials", () => {
    expect(money(124_000, { exact: true })).toBe("$1,240.00");
    expect(money(4000)).toBe("$40");
    expect(money(312)).toBe("$3.12");
    expect(pct(0.834)).toBe("83%");
    expect(pct(null)).toBe("—");
    expect(plural(1, "invite")).toBe("1 invite");
    expect(plural(2, "person", "people")).toBe("2 people");
    expect(initials("Priya Raman")).toBe("PR");
  });
});

describe("SSO form rules", () => {
  it("OIDC needs an https issuer, client ID and a secret (unless stored)", () => {
    expect(Object.keys(validateSso("oidc", { issuer: "http://x", clientId: "", clientSecret: "" }, false)).sort()).toEqual(["clientId", "clientSecret", "issuer"]);
    expect(validateSso("oidc", { issuer: "https://acme.okta.com", clientId: "0oa", clientSecret: "" }, true)).toEqual({});
  });
  it("SAML needs a metadata URL or entity ID + sign-in URL + PEM certificate", () => {
    expect(validateSso("saml", { metadataUrl: "https://idp.example/metadata" }, false)).toEqual({});
    expect(Object.keys(validateSso("saml", {}, false)).sort()).toEqual(["certificate", "entityId", "ssoUrl"]);
    expect(validateSso("saml", { entityId: "e", ssoUrl: "https://idp", certificate: "nope" }, false).certificate).toMatch(/BEGIN CERTIFICATE/);
  });
});

describe("seats and plan locks", () => {
  it("buys enough seats for the invites, never below the plan minimum", () => {
    // New Team org: 1 seat, 1 used, inviting 1 → Team's minimum of 2 (one more seat).
    expect(seatsToBuy({ minSeats: 2, seatsUsed: 1, seats: 1, needed: 1 })).toEqual({ seats: 2, delta: 1 });
    expect(seatsToBuy({ minSeats: 2, seatsUsed: 4, seats: 4, needed: 3 })).toEqual({ seats: 7, delta: 3 });
    // Someone already added seats: nothing to buy.
    expect(seatsToBuy({ minSeats: 1, seatsUsed: 3, seats: 10, needed: 2 })).toEqual({ seats: 10, delta: 0 });
  });
  it("locks SSO and audit export on Team only", () => {
    expect(planLocked("team", "sso")).toBe(true);
    expect(planLocked("team", "auditExport")).toBe(true);
    expect(planLocked("business", "sso")).toBe(false);
    expect(planLocked("enterprise", "auditExport")).toBe(false);
  });
});

describe("invite seat pre-flight", () => {
  it("doesn't count addresses the server will skip", () => {
    // Team, 2 seats: the owner plus a pending invite for bob. Inviting bob again and carol needs one seat, not two.
    const taken = new Set(["owner@x.test", "bob@x.test"]);
    expect(invitePreflight(["bob@x.test", "carol@x.test"], taken, 0)).toEqual({ fresh: ["carol@x.test"], over: 1 });
    expect(invitePreflight(["Bob@x.test"], taken, 0)).toEqual({ fresh: [], over: 0 });
    expect(invitePreflight(["a@x.test", "b@x.test", "c@x.test"], new Set(), 1)).toEqual({ fresh: ["a@x.test", "b@x.test", "c@x.test"], over: 2 });
  });
  it("turns the server's shortfall back into people", () => {
    expect(peopleFromShortage({ used: 2, total: 2, needed: 1 })).toBe(1);
    expect(peopleFromShortage({ used: 3, total: 5, needed: 2 })).toBe(4);
    // Org already over its seats (6 of 5): 3 short means 2 people.
    expect(peopleFromShortage({ used: 6, total: 5, needed: 3 })).toBe(2);
  });
});

describe("Space uploads", () => {
  // A File whose size is faked so the limit tests need no 20 MB buffers.
  const file = (name: string, size = 10, lastModified = 1) => {
    const f = new File(["x"], name, { lastModified });
    Object.defineProperty(f, "size", { value: size });
    return f;
  };
  it("accepts supported types, case-insensitively", () => {
    const r = addUploads([], [file("notes.md"), file("Policy.PDF")]);
    expect(r.files.map((f) => f.name)).toEqual(["notes.md", "Policy.PDF"]);
    expect(r.rejected).toEqual([]);
  });
  it("rejects unsupported, empty and too-big files with a reason", () => {
    const r = addUploads([], [file("logo.png"), file("empty.txt", 0), file("big.pdf", MAX_UPLOAD_BYTES + 1), file("ok.pdf", MAX_UPLOAD_BYTES), file("README")]);
    expect(r.files.map((f) => f.name)).toEqual(["ok.pdf"]);
    expect(r.rejected).toEqual([{ name: "logo.png", reason: "type" }, { name: "empty.txt", reason: "empty" }, { name: "big.pdf", reason: "size" }, { name: "README", reason: "type" }]);
  });
  it("skips a file that is already chosen and keeps the existing order", () => {
    const a = file("a.md", 5, 7);
    const b = file("b.csv");
    const r = addUploads([b, a], [file("a.md", 5, 7), file("c.txt")]);
    expect(r.files.map((f) => f.name)).toEqual(["b.csv", "a.md", "c.txt"]);
    expect(r.rejected).toEqual([]);
  });
  it("caps a batch at 20 files", () => {
    const r = addUploads([], Array.from({ length: 22 }, (_, i) => file(`f${i}.txt`)));
    expect(r.files).toHaveLength(20);
    expect(r.rejected).toEqual([{ name: "f20.txt", reason: "count" }, { name: "f21.txt", reason: "count" }]);
  });
  it("accept list covers every shared extension", () => {
    expect(UPLOAD_ACCEPT.split(",")).toEqual(UPLOAD_EXTENSIONS.map((e) => `.${e}`));
  });
});

describe("Exposure scan targets", () => {
  const space = (id: string, kind: Space["kind"]): Space => ({ id, name: id, kind, description: null, classification: "internal", discoverable: true, ownerId: null, role: "owner", createdAt: "" });
  const src = (id: string, provider: Source["provider"], documents = 1): Source => ({ id, spaceId: "s", provider, connectionRef: null, config: {}, status: "ready", lastSyncedAt: null, error: null, documents, createdAt: "" });
  it("uploads only: nothing to scan, but the org has uploads", () => {
    const r = exposureTargets([space("t1", "team")], [[src("u1", "upload", 3)]], []);
    expect(r).toEqual({ ids: [], hasUploads: true, addHref: "/app/work/spaces/t1?add=drive" });
  });
  it("an empty upload source does not count as uploads", () => {
    expect(exposureTargets([space("t1", "team")], [[src("u1", "upload", 0)]], []).hasUploads).toBe(false);
  });
  it("scannable sources plus earlier findings, deduped", () => {
    const r = exposureTargets([space("t1", "team")], [[src("d1", "drive"), src("w1", "web"), src("s1", "slack")]], [{ sourceId: "d1" }, { sourceId: "old" }, { sourceId: "" }]);
    expect(r.ids.sort()).toEqual(["d1", "old", "s1"]);
  });
  it("Add Google Drive prefers the company Space, then the first shared one", () => {
    expect(exposureTargets([space("t1", "team"), space("c1", "company")], [[], []], []).addHref).toBe("/app/work/spaces/c1?add=drive");
    expect(exposureTargets([space("p1", "personal"), space("t1", "team")], [[], []], []).addHref).toBe("/app/work/spaces/t1?add=drive");
    expect(exposureTargets([], [], []).addHref).toBe("/app/work/spaces");
  });
});

describe("teammate Spaces", () => {
  const sp = (id: string, kind: Space["kind"], role: Space["role"]): Space => ({ id, name: id, kind, description: null, classification: "internal", discoverable: true, ownerId: null, role, createdAt: "" });
  it("offers shared Spaces the caller belongs to, never personal or unjoined ones", () => {
    const list = [sp("c", "company", "reader"), sp("t", "team", "owner"), sp("p", "personal", "owner"), sp("x", "team", null)];
    expect(assignableSpaces(list).map((s) => s.id)).toEqual(["c", "t"]);
  });
});
