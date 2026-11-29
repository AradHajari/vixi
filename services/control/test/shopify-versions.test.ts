// Shopify versions: recipes validated against the SDL, change rows, audit, restore (dry-run / real / conflict / force / checkpoint), ambiguity.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { buildSchema, getVariableValues, parse, validate, type OperationDefinitionNode } from "graphql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, shopifyChanges } from "../src/db/schema";
import { RECIPES } from "../src/services/shopify/versions";
import { recipeFor } from "../src/services/shopify/recipes";
import { canonical } from "../src/services/shopify/versions";
import { CLAUDE, CODEX, type Fx, HERMES, PRODUCT_DELETE, PRODUCT_UPDATE, sc, shopFixture, TAGS_ADD } from "./shopify-fixtures";

const SDL = resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/shopify-schema/admin-2026-04.graphql");
const schema = buildSchema(readFileSync(SDL, "utf8"));

function assertValid(document: string, variables: Record<string, unknown>) {
  const ast = parse(document);
  const errors = validate(schema, ast);
  expect(errors.map((e) => e.message), document).toEqual([]);
  const op = ast.definitions.find((d): d is OperationDefinitionNode => d.kind === "OperationDefinition")!;
  const vars = getVariableValues(schema, op.variableDefinitions ?? [], variables);
  expect(vars.errors?.map((e) => e.message) ?? [], `variables of ${document}`).toEqual([]);
}

const P = "gid://shopify/Product/1";
const V = "gid://shopify/ProductVariant/2";
const INV = "gid://shopify/InventoryItem/3";
const LOC = "gid://shopify/Location/4";
const call = (field: string, args: Record<string, unknown>) => ({ field, alias: field, args });

// state shapes as the recipe's own read query returns them
const SAMPLES: Record<string, { args?: Record<string, unknown>; targets?: string[]; target: string; before: unknown; after: unknown; restorable?: boolean }> = {
  productUpdate: { args: { product: { id: P, title: "x" } }, targets: [P], target: P, before: { id: P, title: "A", descriptionHtml: "<p>a</p>", handle: "a", vendor: "V", productType: "T", tags: ["x"], status: "ACTIVE", templateSuffix: null, seo: { title: null, description: "d" } }, after: { id: P, title: "B" } },
  productCreate: { args: { product: { title: "x" } }, targets: [], target: P, before: null, after: { id: P, title: "New" } },
  productDelete: { args: { input: { id: P } }, targets: [P], target: P, before: { id: P, title: "Gone" }, after: null, restorable: false },
  productChangeStatus: { args: { productId: P, status: "DRAFT" }, targets: [P], target: P, before: { id: P, title: "A", status: "ACTIVE" }, after: { id: P, title: "A", status: "DRAFT" } },
  productVariantsBulkUpdate: { args: { productId: P, variants: [{ id: V, price: "9.00" }] }, targets: [P], target: P, before: { id: P, variants: { nodes: [{ id: V, price: "10.00", compareAtPrice: null, barcode: "1", taxable: true, inventoryPolicy: "DENY" }] } }, after: { id: P, variants: { nodes: [{ id: V, price: "9.00", compareAtPrice: null, barcode: "1", taxable: true, inventoryPolicy: "DENY" }] } } },
  productVariantsBulkCreate: { args: { productId: P, variants: [] }, targets: [], target: V, before: null, after: { id: V, title: "S", product: { id: P } } },
  collectionUpdate: { args: { input: { id: "gid://shopify/Collection/5" } }, targets: ["gid://shopify/Collection/5"], target: "gid://shopify/Collection/5", before: { title: "C", descriptionHtml: "", handle: "c", sortOrder: "MANUAL", templateSuffix: null, seo: { title: null, description: null } }, after: { title: "C2" } },
  collectionCreate: { args: { input: { title: "x" } }, targets: [], target: "gid://shopify/Collection/5", before: null, after: { title: "C" } },
  collectionDelete: { args: { input: { id: "gid://shopify/Collection/5" } }, targets: ["gid://shopify/Collection/5"], target: "gid://shopify/Collection/5", before: { title: "C" }, after: null, restorable: false },
  pageUpdate: { args: { id: "gid://shopify/Page/6", page: { title: "x" } }, targets: ["gid://shopify/Page/6"], target: "gid://shopify/Page/6", before: { title: "P", body: "<p>b</p>", handle: "p", isPublished: true, templateSuffix: null }, after: { title: "P2" } },
  pageCreate: { args: { page: { title: "x" } }, targets: [], target: "gid://shopify/Page/6", before: null, after: { title: "P" } },
  pageDelete: { args: { id: "gid://shopify/Page/6" }, targets: ["gid://shopify/Page/6"], target: "gid://shopify/Page/6", before: { title: "P" }, after: null, restorable: false },
  articleUpdate: { args: { id: "gid://shopify/Article/7", article: {} }, targets: ["gid://shopify/Article/7"], target: "gid://shopify/Article/7", before: { title: "A", body: "b", summary: null, handle: "a", isPublished: true, tags: ["t"], templateSuffix: null }, after: { title: "A2" } },
  articleCreate: { args: { article: {} }, targets: [], target: "gid://shopify/Article/7", before: null, after: { title: "A" } },
  articleDelete: { args: { id: "gid://shopify/Article/7" }, targets: ["gid://shopify/Article/7"], target: "gid://shopify/Article/7", before: { title: "A" }, after: null, restorable: false },
  discountCodeBasicUpdate: { args: { id: "gid://shopify/DiscountCodeNode/8", basicCodeDiscount: {} }, targets: ["gid://shopify/DiscountCodeNode/8"], target: "gid://shopify/DiscountCodeNode/8", before: { codeDiscount: { title: "SAVE10", startsAt: "2026-01-01T00:00:00Z", endsAt: null, usageLimit: 5, appliesOncePerCustomer: true, customerGets: { value: { percentage: 0.1 } } } }, after: { codeDiscount: { title: "SAVE20" } } },
  discountCodeBasicCreate: { args: { basicCodeDiscount: {} }, targets: [], target: "gid://shopify/DiscountCodeNode/8", before: null, after: { codeDiscount: { title: "NEW" } } },
  discountAutomaticBasicUpdate: { args: { id: "gid://shopify/DiscountAutomaticNode/9", automaticBasicDiscount: {} }, targets: ["gid://shopify/DiscountAutomaticNode/9"], target: "gid://shopify/DiscountAutomaticNode/9", before: { automaticDiscount: { title: "Auto", startsAt: "2026-01-01T00:00:00Z", endsAt: null, customerGets: { value: { amount: { amount: "5.0" }, appliesOnEachItem: false } } } }, after: { automaticDiscount: { title: "Auto2" } } },
  discountAutomaticBasicCreate: { args: { automaticBasicDiscount: {} }, targets: [], target: "gid://shopify/DiscountAutomaticNode/9", before: null, after: { automaticDiscount: { title: "Auto" } } },
  inventoryAdjustQuantities: { args: { input: { name: "available", reason: "correction", changes: [{ inventoryItemId: INV, locationId: LOC, delta: -2 }] } }, targets: [`${INV}|${LOC}|available`], target: `${INV}|${LOC}|available`, before: { sku: "S", inventoryLevel: { quantities: [{ name: "available", quantity: 10 }] } }, after: { sku: "S", inventoryLevel: { quantities: [{ name: "available", quantity: 8 }] } } },
  inventorySetQuantities: { args: { input: { name: "on_hand", reason: "correction", quantities: [{ inventoryItemId: INV, locationId: LOC, quantity: 3 }] } }, targets: [`${INV}|${LOC}|on_hand`], target: `${INV}|${LOC}|on_hand`, before: { inventoryLevel: { quantities: [{ name: "on_hand", quantity: 10 }] } }, after: { inventoryLevel: { quantities: [{ name: "on_hand", quantity: 3 }] } } },
  metafieldsSet: { args: { metafields: [{ ownerId: P, namespace: "custom", key: "material", type: "single_line_text_field", value: "wool" }] }, targets: [`${P}|custom|material`], target: `${P}|custom|material`, before: { namespace: "custom", key: "material", type: "single_line_text_field", value: "cotton" }, after: { namespace: "custom", key: "material", type: "single_line_text_field", value: "wool" } },
  orderUpdate: { args: { input: { id: "gid://shopify/Order/10", note: "n" } }, targets: ["gid://shopify/Order/10"], target: "gid://shopify/Order/10", before: { name: "#1001", note: "a", email: "a@b.c", phone: null, tags: ["x"], customAttributes: [{ key: "k", value: "v" }] }, after: { note: "b" } },
  customerUpdate: { args: { input: { id: "gid://shopify/Customer/11", note: "n" } }, targets: ["gid://shopify/Customer/11"], target: "gid://shopify/Customer/11", before: { firstName: "A", lastName: "B", note: "a", tags: ["vip"], taxExempt: false }, after: { note: "b" } },
  tagsAdd: { args: { id: P, tags: ["new"] }, targets: [P], target: P, before: { id: P, tags: ["a"] }, after: { id: P, tags: ["a", "new"] } },
  tagsRemove: { args: { id: P, tags: ["a"] }, targets: [P], target: P, before: { id: P, tags: ["a", "b"] }, after: { id: P, tags: ["b"] } },
  urlRedirectUpdate: { args: { id: "gid://shopify/UrlRedirect/12", urlRedirect: {} }, targets: ["gid://shopify/UrlRedirect/12"], target: "gid://shopify/UrlRedirect/12", before: { path: "/a", target: "/b" }, after: { path: "/a", target: "/c" } },
  urlRedirectCreate: { args: { urlRedirect: {} }, targets: [], target: "gid://shopify/UrlRedirect/12", before: null, after: { path: "/a", target: "/b" } },
  menuUpdate: { args: { id: "gid://shopify/Menu/13", title: "M", items: [] }, targets: ["gid://shopify/Menu/13"], target: "gid://shopify/Menu/13", before: { title: "Main", handle: "main", items: [{ id: "gid://shopify/MenuItem/1", title: "Home", type: "FRONTPAGE", resourceId: null, tags: [], url: "/", items: [{ id: "gid://shopify/MenuItem/2", title: "Sub", type: "HTTP", resourceId: null, tags: [], url: "https://example.com", items: [] }] }] }, after: { title: "Main", items: [] } },
};

describe("snapshot recipes validate against the 2026-04 SDL", () => {
  it("has at least 15 recipes, one per field, each with a sample here", () => {
    expect(RECIPES.length).toBeGreaterThanOrEqual(15);
    expect(new Set(RECIPES.map((r) => r.field)).size).toBe(RECIPES.length);
    expect(RECIPES.map((r) => r.field).sort()).toEqual(Object.keys(SAMPLES).sort());
  });

  for (const r of RECIPES) {
    it(`${r.field}: targets, read query, inverse document and its variables are valid`, () => {
      const s = SAMPLES[r.field]!;
      expect(r.targets(call(r.field, s.args ?? {}))).toEqual(s.targets);
      const read = r.read(s.target);
      assertValid(read.query, read.variables);
      expect(read.path.length).toBeGreaterThan(0);
      const inv = r.inverse(s.target, s.before, s.after);
      if (s.restorable === false) { expect(inv).toBeNull(); expect(r.operation).toBe("delete"); }
      else {
        expect(inv, "inverse").not.toBeNull();
        assertValid(inv!.document, inv!.variables);
      }
      expect(typeof r.label(s.target, s.before, s.after)).toBe("string");
      expect(r.type.length).toBeGreaterThan(0);
    });
    it(`${r.field}: no inverse without a recorded state`, () => {
      const s = SAMPLES[r.field]!;
      if (r.operation === "create") expect(r.inverse(s.target, s.before, null)).toBeNull();
      // For these a missing BEFORE is meaningful (the metafield / tags did not exist), so the inverse removes what was added.
      else if (!["metafieldsSet", "tagsAdd", "tagsRemove"].includes(r.field)) expect(r.inverse(s.target, null, s.after)).toBeNull();
    });
  }
});

let fx: Fx;
beforeAll(async () => { fx = await shopFixture(); await fx.auto(); }, 240_000);
afterAll(async () => { await fx.close(); });

const rows = () => fx.t.ctx.db.select().from(shopifyChanges).where(eq(shopifyChanges.storeId, fx.store.id)).orderBy(shopifyChanges.seq);
const title = (id: string) => String(fx.mock.store.byGid(id)!.title);
const changes = async () => (await fx.api("GET", `/v1/shopify/changes?storeId=${fx.store.id}&limit=100`)).json() as { changes: Array<Record<string, any>>; next: number | null };
const upd = (id: string, t: string, client = HERMES) => fx.mutate(PRODUCT_UPDATE, { product: { id, title: t } }, { reason: `rename to ${t}` }, client);

describe("guards on writes", () => {
  it("needs confirm_shop equal to the store and a reason of 3+ characters", async () => {
    const id = fx.firstProduct().id;
    const before = fx.mock.calls.length;
    const vars = { product: { id, title: "Nope" } };
    const a = await fx.call("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: vars, reason: "fine reason" });
    expect(sc(a).error.code).toBe("SHOP_CONFIRMATION_REQUIRED");
    expect(sc(a).error.message).toContain(fx.mock.shop);
    const b = await fx.call("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: vars, reason: "fine reason", confirm_shop: "other-shop.myshopify.com" });
    expect(sc(b).error.code).toBe("SHOP_CONFIRMATION_REQUIRED");
    const c = await fx.call("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: vars, confirm_shop: fx.mock.shop });
    expect(sc(c).error.code).toBe("MUTATION_REASON_REQUIRED");
    const d = await fx.call("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: vars, confirm_shop: fx.mock.shop, reason: "ab" });
    expect(sc(d).error.code).toBe("MUTATION_REASON_REQUIRED");
    expect([a, b, c, d].every((r) => r.isError)).toBe(true);
    expect(fx.mock.calls.length).toBe(before); // nothing reached Shopify, not even the snapshot reads
    expect(title(id)).not.toBe("Nope");
    // a short domain form is accepted
    const ok = await fx.call("shopify_graphql_mutation", { document: PRODUCT_UPDATE, variables: { product: { id, title: "Guarded ok" } }, reason: "fine reason", confirm_shop: fx.mock.shop.replace(".myshopify.com", "") });
    expect(sc(ok).ok).toBe(true);
  });

  it("keeps reads and writes on their own tools", async () => {
    const q = await fx.call("shopify_graphql_query", { query: PRODUCT_UPDATE, variables: { product: { id: fx.firstProduct().id, title: "x" } } });
    expect(sc(q).error.code).toBe("NOT_A_QUERY");
    const m = await fx.call("shopify_graphql_mutation", { document: "query { shop { name } }", confirm_shop: fx.mock.shop, reason: "just reading" });
    expect(sc(m).error.code).toBe("NOT_A_MUTATION");
    const bad = await fx.call("shopify_graphql_mutation", { document: "mutation {", confirm_shop: fx.mock.shop, reason: "broken doc" });
    expect(sc(bad).error.code).toBe("GRAPHQL_PARSE");
  });
});

describe("change rows, labels, audit", () => {
  it("records seq, client label, before/after (server side only) and an audit row per client", async () => {
    const [p1, p2, p3] = fx.mock.store.list("products");
    const start = (await rows()).length;
    const r1 = await upd(p1!.id, "Row one", HERMES);
    const r2 = await upd(p2!.id, "Row two", CLAUDE);
    const r3 = await upd(p3!.id, "Row three", CODEX);
    for (const r of [r1, r2, r3]) expect(sc(r)).toMatchObject({ ok: true, change_status: "completed", approval: "not_required" });
    expect(sc(r1).history).toMatchObject({ recorded: true, restorable: true });
    const all = await rows();
    const mine = all.slice(start);
    expect(mine.map((r) => r.seq)).toEqual([start + 1, start + 2, start + 3]);
    expect(mine.map((r) => [r.clientKind, r.clientLabel])).toEqual([["hermes", "Hermes"], ["claude_code", "Claude Code"], ["codex", "Codex"]]);
    expect(mine[0]).toMatchObject({ status: "completed", risk: "normal", fields: ["productUpdate"], operationName: "Upd", reason: "rename to Row one" });
    expect(mine[0]!.docSha256).toMatch(/^[0-9a-f]{64}$/);
    const e = (mine[0]!.entries as Array<Record<string, any>>)[0]!;
    expect(e).toMatchObject({ resource: p1!.id, type: "Product", operation: "update", restorable: true });
    expect(e.before.title).not.toBe("Row one");
    expect(e.after.title).toBe("Row one");
    expect(e.inverse.document).toContain("productUpdate");

    // public shape: no before / after / inverse anywhere
    const pub = (await changes()).changes;
    const last = pub.find((c) => c.seq === start + 1)!;
    expect(last).toMatchObject({ client: { kind: "hermes", label: "Hermes" }, status: "completed", approval: "not_required", fields: ["productUpdate"], restoreOf: null });
    expect(last.entries[0]).toEqual({ resource: p1!.id, type: "Product", label: expect.stringContaining("Product"), operation: "update", restorable: true, note: null });
    const raw = JSON.stringify(pub);
    for (const k of ['"before"', '"after"', '"inverse"', "docSha256", "varsSha256", "agentConnectionId"]) expect(raw).not.toContain(k);
    expect(pub.find((c) => c.seq === start + 2)!.client).toEqual({ kind: "claude_code", label: "Claude Code" });

    const audits = (await fx.t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.mutation"))).slice(-3);
    expect(audits.map((a) => a.actor)).toEqual(["hermes", "claude_code", "codex"]);
    expect(audits[1]!.meta).toMatchObject({ client: { kind: "claude_code", label: "Claude Code" }, changeId: mine[1]!.id, risk: "normal", fields: ["productUpdate"], reason: "rename to Row two", status: "completed" });
    expect(audits[0]!.target).toBe(fx.mock.shop);
  });

  it("allocates unique seq numbers under concurrency", async () => {
    const ps = fx.mock.store.list("products").slice(0, 6);
    const start = (await rows()).length;
    await Promise.all(ps.map((p, i) => fx.mutate(TAGS_ADD, { id: p.id, tags: [`par${i}`] })));
    const seqs = (await rows()).slice(start).map((r) => r.seq);
    expect(seqs).toHaveLength(6);
    expect(new Set(seqs).size).toBe(6);
  });

  it("pages history newest first with a cursor, and version_history / version_show agree", async () => {
    const page1 = (await fx.api("GET", `/v1/shopify/changes?storeId=${fx.store.id}&limit=3`)).json();
    expect(page1.changes).toHaveLength(3);
    expect(page1.changes[0].seq).toBeGreaterThan(page1.changes[1].seq);
    expect(page1.next).toBe(page1.changes[2].seq);
    const page2 = (await fx.api("GET", `/v1/shopify/changes?storeId=${fx.store.id}&limit=3&before=${page1.next}`)).json();
    expect(page2.changes[0].seq).toBeLessThan(page1.next);
    // default store when storeId is omitted
    expect((await fx.api("GET", "/v1/shopify/changes?limit=2")).json().changes).toHaveLength(2);
    expect((await fx.api("GET", `/v1/shopify/changes?storeId=${crypto.randomUUID()}`)).statusCode).toBe(404);
    const h = sc(await fx.call("version_history", { limit: 3 }));
    expect(h.changes.map((c: { seq: number }) => c.seq)).toEqual(page1.changes.map((c: { seq: number }) => c.seq));
    const s = sc(await fx.call("version_show", { change: h.changes[0].seq }));
    expect(s.change.id).toBe(h.changes[0].id);
    expect(sc(await fx.call("version_show", { change: h.changes[0].id })).change.seq).toBe(h.changes[0].seq);
    expect(sc(await fx.call("version_show", { change: 99999 })).error.code).toBe("CHANGE_NOT_FOUND");
  });
});

describe("restore", () => {
  it("dry-run, real restore, restoreOf row, audit, and restoring twice", async () => {
    const id = fx.mock.store.list("products")[3]!.id;
    const original = title(id);
    const run = await upd(id, "Temporary name");
    const seq = sc(run).history.seq as number;
    expect(title(id)).toBe("Temporary name");

    const dry = sc(await fx.call("version_restore", { change: seq, dry_run: true }));
    expect(dry).toMatchObject({ ok: true, dryRun: true, wouldRestore: 1, conflicts: 0 });
    expect(dry.changes[0].steps[0]).toMatchObject({ action: "restore", operation: "update" });
    expect(title(id)).toBe("Temporary name");

    const noConfirm = sc(await fx.call("version_restore", { change: seq, reason: "undo the rename" }));
    expect(noConfirm.error.code).toBe("SHOP_CONFIRMATION_REQUIRED");
    const noReason = sc(await fx.call("version_restore", { change: seq, confirm_shop: fx.mock.shop }));
    expect(noReason.error.code).toBe("MUTATION_REASON_REQUIRED");

    const real = await fx.call("version_restore", { change: seq, confirm_shop: fx.mock.shop, reason: "undo the rename" });
    expect(sc(real)).toMatchObject({ ok: true, dryRun: false, failed: null });
    expect(sc(real).restored).toHaveLength(1);
    expect(title(id)).toBe(original);

    const all = await rows();
    const orig = all.find((r) => r.seq === seq)!;
    expect(orig.status).toBe("restored");
    const rest = all.find((r) => r.restoreOf === orig.id)!;
    expect(rest).toMatchObject({ status: "completed", reason: "undo the rename", clientKind: "hermes", approval: "not_required" });
    expect(rest.seq).toBeGreaterThan(seq);
    expect((await changes()).changes.find((c) => c.id === rest.id)).toMatchObject({ restoreOf: orig.id, status: "completed" });
    const a = (await fx.t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.restore"))).at(-1)!;
    expect(a).toMatchObject({ actor: "hermes" });
    expect(a.meta).toMatchObject({ changeId: rest.id, restoreOf: orig.id, reason: "undo the rename" });

    const again = sc(await fx.call("version_restore", { change: seq, confirm_shop: fx.mock.shop, reason: "once more" }));
    expect(again.error.code).toBe("ALREADY_RESTORED");
  });

  it("detects edits made since, refuses without force, and overwrites with force", async () => {
    const id = fx.mock.store.list("products")[4]!.id;
    const original = title(id);
    const first = await upd(id, "Edit one");
    await upd(id, "Edit two"); // a later change touches the same record
    const seq = sc(first).history.seq as number;

    const dry = sc(await fx.call("version_restore", { change: seq, dry_run: true }));
    expect(dry.conflicts).toBe(1);
    expect(dry.changes[0].steps[0]).toMatchObject({ action: "conflict", conflictFields: ["title"] });
    expect(JSON.stringify(dry)).not.toContain("Edit two"); // field names only, never the current or recorded values
    expect(JSON.stringify(dry)).not.toMatch(/"(before|after|inverse)"/);

    const refused = await fx.call("version_restore", { change: seq, confirm_shop: fx.mock.shop, reason: "go back" });
    expect(refused.isError).toBe(true);
    expect(sc(refused).error.code).toBe("RESTORE_CONFLICT");
    expect(title(id)).toBe("Edit two");
    expect((await rows()).find((r) => r.seq === seq)!.status).toBe("completed");

    const forced = sc(await fx.call("version_restore", { change: seq, confirm_shop: fx.mock.shop, reason: "go back", force: true }));
    expect(forced.ok).toBe(true);
    expect(title(id)).toBe(original);
  });

  it("restores everything after a checkpoint, newest first", async () => {
    const [a, b] = fx.mock.store.list("products").slice(5, 7);
    const ta = title(a!.id), tb = title(b!.id);
    const head = (await rows()).at(-1)!.seq;
    await upd(a!.id, "CP a1");
    await upd(b!.id, "CP b1");
    await upd(a!.id, "CP a2");
    const dry = sc(await fx.call("version_restore", { checkpoint: head, dry_run: true }));
    expect(dry.changes.map((c: { seq: number }) => c.seq)).toEqual([head + 3, head + 2, head + 1]);
    const r = sc(await fx.call("version_restore", { checkpoint: head, confirm_shop: fx.mock.shop, reason: "back to the checkpoint" }));
    expect(r).toMatchObject({ ok: true, failed: null });
    expect(r.restored.map((x: { seq: number }) => x.seq)).toEqual([head + 3, head + 2, head + 1]);
    expect(title(a!.id)).toBe(ta);
    expect(title(b!.id)).toBe(tb);
    expect(sc(await fx.call("version_restore", { checkpoint: (await rows()).at(-1)!.seq, confirm_shop: fx.mock.shop, reason: "nothing after" })).error.code).toBe("NOTHING_TO_RESTORE");
  });

  it("restores a create by deleting what was created", async () => {
    const r = await fx.mutate("mutation C($product: ProductCreateInput!) { productCreate(product: $product) { product { id title } userErrors { field message } } }", { product: { title: "Created by test" } });
    const id = sc(r).data.productCreate.product.id as string;
    expect(fx.mock.store.byGid(id)).toBeTruthy();
    expect(sc(r).history).toMatchObject({ restorable: true });
    const ch = (await changes()).changes.find((c) => c.seq === sc(r).history.seq)!;
    expect(ch.entries[0]).toMatchObject({ operation: "create", restorable: true, type: "Product", resource: id });
    const restored = sc(await fx.call("version_restore", { change: ch.seq, confirm_shop: fx.mock.shop, reason: "remove the test product" }));
    expect(restored.ok).toBe(true);
    expect(fx.mock.store.byGid(id)).toBeUndefined();
  });

  it("records deletes but says they cannot be recreated", async () => {
    const id = fx.mock.store.list("products").at(-1)!.id;
    const r = await fx.mutate(PRODUCT_DELETE, { input: { id } });
    expect(sc(r)).toMatchObject({ ok: true });
    expect(sc(r).history.restorable).toBe(false);
    expect(sc(r).history.note).toMatch(/cannot be restored/i);
    const ch = (await changes()).changes.find((c) => c.seq === sc(r).history.seq)!;
    expect(ch.entries[0]).toMatchObject({ operation: "delete", restorable: false });
    expect(ch.entries[0].note).toMatch(/cannot be recreated with the same id/);
    expect(ch.risk).toBe("high");
    const res = sc(await fx.call("version_restore", { change: ch.seq, confirm_shop: fx.mock.shop, reason: "bring it back" }));
    expect(res.error.code).toBe("NOT_RESTORABLE");
    expect(sc(await fx.call("version_restore", { change: ch.seq, dry_run: true })).wouldRestore).toBe(0);
  });

  it("records a mutation without a recipe with entries [] and says so", async () => {
    const r = await fx.mutate("mutation S { segmentCreate(name: \"Test segment\", query: \"number_of_orders > 1\") { segment { id } userErrors { field message } } }", {});
    // segmentCreate has no snapshot recipe
    const out = sc(r);
    expect(out.history).toMatchObject({ recorded: true, restorable: false });
    expect(out.history.note).toMatch(/no snapshot recipe/);
    const row = (await rows()).find((x) => x.seq === out.history.seq)!;
    expect(row.entries).toEqual([]);
    expect(row.fields).toEqual(["segmentCreate"]);
    expect(row.requestId).toBeTruthy();
  });
});

describe("failures", () => {
  it("records user errors as rejected and keeps no entries", async () => {
    const r = await fx.mutate(PRODUCT_UPDATE, { product: { id: "gid://shopify/Product/999999999", title: "Ghost" } });
    expect(r.isError).toBe(true);
    expect(sc(r).ok).toBe(false);
    expect(sc(r).user_errors.length).toBeGreaterThan(0);
    const ch = (await changes()).changes.find((c) => c.seq === sc(r).history.seq)!;
    expect(ch).toMatchObject({ status: "rejected", entries: [] });
    expect(ch.userErrors.length).toBeGreaterThan(0);
  });

  it("never retries a mutation: a dropped response is ambiguous, applied once", async () => {
    const id = fx.mock.store.list("products")[8]!.id;
    const callsBefore = fx.mock.calls.length;
    fx.mock.failNext("network_after", { when: "mutation" });
    const r = await upd(id, "Ambiguous");
    expect(r.isError).toBe(true);
    expect(sc(r).error.code).toBe("TRANSPORT_AMBIGUITY");
    expect(sc(r).error.changeId).toBeTruthy();
    expect(fx.mock.calls.slice(callsBefore).filter((c) => c.mutation)).toHaveLength(1);
    expect(title(id)).toBe("Ambiguous"); // it was applied, the client just never heard
    const row = (await rows()).at(-1)!;
    expect(row.status).toBe("ambiguous");
    expect(row.id).toBe(sc(r).error.changeId);
    const a = (await fx.t.ctx.db.select().from(audit).where(eq(audit.action, "shopify.mutation"))).find((x) => (x.meta as { changeId?: string }).changeId === row.id)!;
    expect(a.meta).toMatchObject({ status: "ambiguous", changeId: row.id });
  });

  it("flips the store to needs_attention when Shopify rejects the token during a write", { timeout: 180_000 }, async () => {
    const f2 = await shopFixture();
    try {
      await f2.auto();
      f2.mock.revokeToken();
      const r = await f2.mutate(PRODUCT_UPDATE, { product: { id: f2.firstProduct().id, title: "Revoked" } });
      expect(sc(r).error.code).toBe("STORE_NEEDS_ATTENTION");
      const s = (await f2.api("GET", "/v1/shopify/stores")).json();
      expect(s[0]).toMatchObject({ state: "needs_attention", needsReconnect: true });
    } finally { await f2.close(); }
  });
});

// Every field with a recipe, end to end on the mock: change it, restore it, the recorded view is back.
describe("recipes restore real state on the mock", () => {
  const snap = async (field: string, target: string) => {
    const q = recipeFor(field)!.read(target);
    const r = sc(await fx.call("shopify_graphql_query", { query: q.query, variables: q.variables }));
    expect(r.ok, JSON.stringify(r.errors ?? r.error)).toBe(true);
    return q.path.split(".").reduce((v: any, k) => (v == null ? null : v[k] ?? null), r.data);
  };
  const first = (table: Parameters<typeof fx.mock.store.list>[0]) => fx.mock.store.list(table)[0]!;

  const scenarios: Array<{ field: string; target: () => string; doc: string; vars: () => Record<string, unknown> }> = [
    { field: "productUpdate", target: () => first("products").id, doc: PRODUCT_UPDATE, vars: () => ({ product: { id: first("products").id, title: "Scenario title", descriptionHtml: "<p>new</p>", tags: ["s1"], seo: { title: "seo t" } } }) },
    { field: "productChangeStatus", target: () => first("products").id, doc: "mutation S($productId: ID!, $status: ProductStatus!) { productChangeStatus(productId: $productId, status: $status) { product { id } userErrors { field message } } }", vars: () => ({ productId: first("products").id, status: "ARCHIVED" }) },
    { field: "productVariantsBulkUpdate", target: () => first("products").id, doc: "mutation S($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id } userErrors { field message } } }", vars: () => ({ productId: first("products").id, variants: fx.mock.store.variantsOf(first("products").id).map((v) => ({ id: v.id, price: "123.45" })) }) },
    { field: "collectionUpdate", target: () => first("collections").id, doc: "mutation S($input: CollectionInput!) { collectionUpdate(input: $input) { collection { id } userErrors { field message } } }", vars: () => ({ input: { id: first("collections").id, title: "Renamed collection", descriptionHtml: "<p>d</p>" } }) },
    { field: "pageUpdate", target: () => first("pages").id, doc: "mutation S($id: ID!, $page: PageUpdateInput!) { pageUpdate(id: $id, page: $page) { page { id } userErrors { field message } } }", vars: () => ({ id: first("pages").id, page: { title: "Renamed page", body: "<p>x</p>" } }) },
    { field: "articleUpdate", target: () => first("articles").id, doc: "mutation S($id: ID!, $article: ArticleUpdateInput!) { articleUpdate(id: $id, article: $article) { article { id } userErrors { field message } } }", vars: () => ({ id: first("articles").id, article: { title: "Renamed article", tags: ["z"] } }) },
    { field: "discountCodeBasicUpdate", target: () => fx.mock.store.list("discounts").find((d) => String(d.id).includes("DiscountCodeNode"))!.id, doc: "mutation S($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) { discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) { codeDiscountNode { id } userErrors { field message } } }", vars: () => ({ id: fx.mock.store.list("discounts").find((d) => String(d.id).includes("DiscountCodeNode"))!.id, basicCodeDiscount: { title: "RENAMED10", usageLimit: 3 } }) },
    { field: "tagsAdd", target: () => first("customers").id, doc: TAGS_ADD, vars: () => ({ id: first("customers").id, tags: ["scenario-tag"] }) },
    { field: "orderUpdate", target: () => first("orders").id, doc: "mutation S($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }", vars: () => ({ input: { id: first("orders").id, note: "scenario note", tags: ["scenario"] } }) },
    { field: "customerUpdate", target: () => first("customers").id, doc: "mutation S($input: CustomerInput!) { customerUpdate(input: $input) { customer { id } userErrors { field message } } }", vars: () => ({ input: { id: first("customers").id, note: "scenario note", tags: ["scenario"] } }) },
    { field: "urlRedirectUpdate", target: () => first("redirects").id, doc: "mutation S($id: ID!, $urlRedirect: UrlRedirectInput!) { urlRedirectUpdate(id: $id, urlRedirect: $urlRedirect) { urlRedirect { id } userErrors { field message } } }", vars: () => ({ id: first("redirects").id, urlRedirect: { target: "/somewhere-else" } }) },
    { field: "menuUpdate", target: () => fx.mock.store.list("menus").find((m) => m.handle === "footer")!.id, doc: "mutation S($id: ID!, $title: String!, $items: [MenuItemUpdateInput!]!) { menuUpdate(id: $id, title: $title, items: $items) { menu { id } userErrors { field message } } }", vars: () => ({ id: fx.mock.store.list("menus").find((m) => m.handle === "footer")!.id, title: "Renamed menu", items: [{ title: "Only link", type: "HTTP", url: "https://example.com" }] }) },
    { field: "metafieldsSet", target: () => `${first("products").id}|custom|material`, doc: "mutation S($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message } } }", vars: () => ({ metafields: [{ ownerId: first("products").id, namespace: "custom", key: "material", type: "single_line_text_field", value: "scenario wool" }] }) },
  ];

  for (const s of scenarios) {
    it(`${s.field}: change, then restore puts the recorded state back`, async () => {
      const target = s.target();
      const before = await snap(s.field, target);
      const r = await fx.mutate(s.doc, s.vars());
      expect(sc(r).ok, JSON.stringify(sc(r).user_errors ?? sc(r).error ?? sc(r).errors)).toBe(true);
      const after = await snap(s.field, target);
      expect(canonical(after)).not.toBe(canonical(before));
      expect(sc(r).history.restorable, JSON.stringify(sc(r).history)).toBe(true);
      const res = sc(await fx.call("version_restore", { change: sc(r).history.seq, confirm_shop: fx.mock.shop, reason: `undo ${s.field}` }));
      expect(res, JSON.stringify(res)).toMatchObject({ ok: true, failed: null });
      // a menu restore re-creates items, so their ids are new
      const same = (v: unknown) => canonical(s.field === "menuUpdate" ? JSON.parse(JSON.stringify(v), (k, x) => (k === "id" && typeof x === "string" && x.includes("MenuItem") ? undefined : x)) : v);
      expect(same(await snap(s.field, target))).toBe(same(before));
    });
  }

  it("inventoryAdjustQuantities and inventorySetQuantities restore the quantity", async () => {
    const lvl = fx.mock.store.list("inventoryLevels")[0]!;
    const target = (name: string) => `${lvl.itemId}|${lvl.locationId}|${name}`;
    const adj = "mutation S($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }";
    const set = "mutation S($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }";
    const b1 = await snap("inventoryAdjustQuantities", target("available"));
    const r1 = await fx.mutate(adj, { input: { name: "available", reason: "correction", changes: [{ inventoryItemId: lvl.itemId, locationId: lvl.locationId, delta: 7 }] } });
    expect(sc(r1).ok, JSON.stringify(sc(r1))).toBe(true);
    expect(canonical(await snap("inventoryAdjustQuantities", target("available")))).not.toBe(canonical(b1));
    expect(sc(await fx.call("version_restore", { change: sc(r1).history.seq, confirm_shop: fx.mock.shop, reason: "undo stock" })).ok).toBe(true);
    expect(canonical(await snap("inventoryAdjustQuantities", target("available")))).toBe(canonical(b1));

    const cur = (await snap("inventorySetQuantities", target("on_hand"))).inventoryLevel.quantities[0].quantity as number;
    const r2 = await fx.mutate(set, { input: { name: "on_hand", reason: "correction", quantities: [{ inventoryItemId: lvl.itemId, locationId: lvl.locationId, quantity: cur + 11, changeFromQuantity: cur }] } });
    expect(sc(r2).ok, JSON.stringify(sc(r2))).toBe(true);
    expect(sc(await fx.call("version_restore", { change: sc(r2).history.seq, confirm_shop: fx.mock.shop, reason: "undo stock set" })).ok).toBe(true);
    expect((await snap("inventorySetQuantities", target("on_hand"))).inventoryLevel.quantities[0].quantity).toBe(cur);
  });

  it("creates restore by deleting (page, collection, redirect, discount code)", async () => {
    const creates: Array<{ doc: string; vars: Record<string, unknown>; pick: (d: any) => string; table: Parameters<typeof fx.mock.store.list>[0] }> = [
      { doc: "mutation S($page: PageCreateInput!) { pageCreate(page: $page) { page { id } userErrors { field message } } }", vars: { page: { title: "Temp page", body: "<p>x</p>" } }, pick: (d) => d.pageCreate.page.id, table: "pages" },
      { doc: "mutation S($input: CollectionInput!) { collectionCreate(input: $input) { collection { id } userErrors { field message } } }", vars: { input: { title: "Temp collection" } }, pick: (d) => d.collectionCreate.collection.id, table: "collections" },
      { doc: "mutation S($urlRedirect: UrlRedirectInput!) { urlRedirectCreate(urlRedirect: $urlRedirect) { urlRedirect { id } userErrors { field message } } }", vars: { urlRedirect: { path: "/temp-redirect", target: "/" } }, pick: (d) => d.urlRedirectCreate.urlRedirect.id, table: "redirects" },
      { doc: "mutation S($basicCodeDiscount: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) { codeDiscountNode { id } userErrors { field message } } }", vars: { basicCodeDiscount: { title: "TEMP5", code: "TEMP5", startsAt: "2026-01-01T00:00:00Z", customerSelection: { all: true }, customerGets: { value: { percentage: 0.05 }, items: { all: true } } } }, pick: (d) => d.discountCodeBasicCreate.codeDiscountNode.id, table: "discounts" },
    ];
    for (const c of creates) {
      const r = await fx.mutate(c.doc, c.vars);
      expect(sc(r).ok, JSON.stringify(sc(r).user_errors ?? sc(r).error)).toBe(true);
      const id = c.pick(sc(r).data);
      expect(fx.mock.store.byGid(id)).toBeTruthy();
      expect(sc(r).history.restorable).toBe(true);
      expect(sc(await fx.call("version_restore", { change: sc(r).history.seq, confirm_shop: fx.mock.shop, reason: "remove temp" })).ok).toBe(true);
      expect(fx.mock.store.byGid(id)).toBeUndefined();
    }
  });
});
