import { describe, expect, it } from "vitest";
import { gql, gqlBody, makeMock } from "./test-utils.js";

describe("pages", () => {
  it("create -> read -> update -> read -> delete", async () => {
    const m = makeMock();
    const c = await gql(m, `mutation { pageCreate(page: { title: "Our Story", body: "<p>Hello <b>world</b></p>", isPublished: false }) { page { id handle title bodySummary isPublished publishedAt } userErrors { field message code } } }`);
    expect(c.pageCreate.userErrors).toEqual([]);
    const p = c.pageCreate.page;
    expect(p).toMatchObject({ handle: "our-story", title: "Our Story", isPublished: false, publishedAt: null });
    expect(p.bodySummary).toBe("Hello world");
    const u = await gql(m, `mutation { pageUpdate(id: "${p.id}", page: { title: "Our History", isPublished: true, handle: "history", redirectNewHandle: true }) { page { title handle isPublished publishedAt } userErrors { message } } }`);
    expect(u.pageUpdate.page).toMatchObject({ title: "Our History", handle: "history", isPublished: true });
    expect(u.pageUpdate.page.publishedAt).not.toBeNull();
    const redirects = (await gql(m, `{ urlRedirects(first: 20, query: "path:/pages/our-story") { nodes { target } } }`)).urlRedirects.nodes;
    expect(redirects[0].target).toBe("/pages/history");
    expect((await gql(m, `{ pages(first: 10, query: "published_status:published title:history") { nodes { id } } }`)).pages.nodes.map((n: any) => n.id)).toEqual([p.id]);
    const del = await gql(m, `mutation { pageDelete(id: "${p.id}") { deletedPageId userErrors { message } } }`);
    expect(del.pageDelete.deletedPageId).toBe(p.id);
    expect((await gql(m, `{ page(id: "${p.id}") { id } }`)).page).toBeNull();
  });

  it("validates blank titles, taken handles and unknown ids", async () => {
    const m = makeMock();
    const blank = await gql(m, `mutation { pageCreate(page: { title: "" }) { page { id } userErrors { field message code } } }`);
    expect(blank.pageCreate.userErrors[0]).toMatchObject({ field: ["page", "title"], message: "Title can't be blank", code: "BLANK" });
    const taken = await gql(m, `mutation { pageCreate(page: { title: "x", handle: "about-us" }) { userErrors { field code } } }`);
    expect(taken.pageCreate.userErrors[0]).toMatchObject({ field: ["page", "handle"], code: "TAKEN" });
    const upd = await gql(m, `mutation { pageUpdate(id: "gid://shopify/Page/404", page: { title: "x" }) { userErrors { field message } } }`);
    expect(upd.pageUpdate.userErrors[0]).toMatchObject({ field: ["id"], message: "Page does not exist" });
    const del = await gql(m, `mutation { pageDelete(id: "gid://shopify/Page/404") { userErrors { message } } }`);
    expect(del.pageDelete.userErrors[0].message).toBe("Page does not exist");
  });
});

describe("blogs and articles", () => {
  it("article create -> update -> read through blog -> delete", async () => {
    const m = makeMock();
    const blog = (await gql(m, `{ blogs(first: 1) { nodes { id title articlesCount { count } } } }`)).blogs.nodes[0];
    expect(blog.articlesCount.count).toBe(3);
    const c = await gql(m, `mutation($a: ArticleCreateInput!) { articleCreate(article: $a) { article { id title handle isPublished tags author { name } blog { title } } userErrors { field message code } } }`, {
      a: { blogId: blog.id, title: "Launch day", body: "<p>We launched</p>", author: { name: "Sam" }, tags: ["news", "launch"], isPublished: true },
    });
    expect(c.articleCreate.userErrors).toEqual([]);
    const art = c.articleCreate.article;
    expect(art).toMatchObject({ handle: "launch-day", isPublished: true, tags: ["launch", "news"], author: { name: "Sam" }, blog: { title: "News" } });
    const u = await gql(m, `mutation($id: ID!, $a: ArticleUpdateInput!) { articleUpdate(id: $id, article: $a) { article { title summary isPublished } userErrors { message } } }`, { id: art.id, a: { title: "Launch day!", summary: "<p>sum</p>", isPublished: false } });
    expect(u.articleUpdate.article).toEqual({ title: "Launch day!", summary: "<p>sum</p>", isPublished: false });
    const viaBlog = (await gql(m, `{ blog(id: "${blog.id}") { articles(first: 10, reverse: true) { nodes { id } } articlesCount { count } } }`)).blog;
    expect(viaBlog.articlesCount.count).toBe(4);
    expect(viaBlog.articles.nodes[0].id).toBe(art.id);
    expect((await gql(m, `{ articles(first: 10, query: "tag:launch") { nodes { id } } }`)).articles.nodes.map((n: any) => n.id)).toEqual([art.id]);
    expect((await gql(m, `mutation { articleDelete(id: "${art.id}") { deletedArticleId } }`)).articleDelete.deletedArticleId).toBe(art.id);
  });

  it("validates articles: author, blog and title", async () => {
    const m = makeMock();
    const blog = (await gql(m, `{ blogs(first: 1) { nodes { id } } }`)).blogs.nodes[0].id;
    const run = (a: any, blogArg = "") => gql(m, `mutation($a: ArticleCreateInput!) { articleCreate(article: $a ${blogArg}) { article { id } userErrors { field message code } } }`, { a });
    expect((await run({ blogId: blog, title: "", author: { name: "x" } })).articleCreate.userErrors[0]).toMatchObject({ field: ["article", "title"], code: "BLANK" });
    expect((await run({ blogId: blog, title: "T", author: {} })).articleCreate.userErrors[0].code).toBe("AUTHOR_FIELD_REQUIRED");
    expect((await run({ blogId: "gid://shopify/Blog/404", title: "T", author: { name: "x" } })).articleCreate.userErrors[0].message).toBe("Blog does not exist");
    expect((await run({ title: "T", author: { name: "x" } })).articleCreate.userErrors[0].code).toBe("BLOG_REFERENCE_REQUIRED");
    const viaTitle = await run({ title: "T", author: { name: "x" } }, `, blog: { title: "Fresh blog" }`);
    expect(viaTitle.articleCreate.userErrors).toEqual([]);
    expect((await gql(m, `{ blogs(first: 5, query: "title:fresh") { nodes { title } } }`)).blogs.nodes[0].title).toBe("Fresh blog");
  });
});

describe("menus and redirects", () => {
  it("menuUpdate replaces nested items and resolves resource urls", async () => {
    const m = makeMock();
    const menu = (await gql(m, `{ menus(first: 5, query: "handle:main-menu") { nodes { id title } } }`)).menus.nodes[0];
    const col = (await gql(m, `{ collections(first: 1) { nodes { id handle } } }`)).collections.nodes[0];
    const r = await gql(m, `mutation($id: ID!, $items: [MenuItemUpdateInput!]!) { menuUpdate(id: $id, title: "Main menu", items: $items) { menu { items { title type url resourceId items { title url } } } userErrors { field message } } }`, {
      id: menu.id, items: [{ title: "Shop", type: "COLLECTION", resourceId: col.id, items: [{ title: "Docs", type: "HTTP", url: "https://example.com/docs" }] }, { title: "Contact", type: "HTTP", url: "/pages/contact" }],
    });
    expect(r.menuUpdate.userErrors).toEqual([]);
    const items = r.menuUpdate.menu.items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: "Shop", url: `/collections/${col.handle}`, items: [{ title: "Docs", url: "https://example.com/docs" }] });
    const bad = await gql(m, `mutation($id: ID!) { menuUpdate(id: $id, title: "", items: [{ title: "x", type: COLLECTION, resourceId: "gid://shopify/Collection/404" }, { title: "y", type: HTTP }]) { userErrors { field message } } }`, { id: menu.id });
    expect(bad.menuUpdate.userErrors.map((e: any) => e.field)).toEqual([["title"], ["items", "0", "resourceId"], ["items", "1", "url"]]);
  });

  it("url redirects: create -> read -> update -> delete with validation", async () => {
    const m = makeMock();
    const c = await gql(m, `mutation { urlRedirectCreate(urlRedirect: { path: "/old-hat", target: "/products/new-hat" }) { urlRedirect { id path target } userErrors { field message } } }`);
    const r = c.urlRedirectCreate.urlRedirect;
    expect(r).toMatchObject({ path: "/old-hat", target: "/products/new-hat" });
    const dup = await gql(m, `mutation { urlRedirectCreate(urlRedirect: { path: "/old-hat", target: "/x" }) { userErrors { field message } } }`);
    expect(dup.urlRedirectCreate.userErrors[0]).toMatchObject({ field: ["urlRedirect", "path"], message: "Path has already been taken" });
    expect((await gql(m, `mutation { urlRedirectCreate(urlRedirect: { path: "no-slash", target: "/x" }) { userErrors { message } } }`)).urlRedirectCreate.userErrors[0].message).toBe("Path must start with /");
    const u = await gql(m, `mutation { urlRedirectUpdate(id: "${r.id}", urlRedirect: { target: "/products/best-hat" }) { urlRedirect { path target } userErrors { message } } }`);
    expect(u.urlRedirectUpdate.urlRedirect).toEqual({ path: "/old-hat", target: "/products/best-hat" });
    expect((await gql(m, `{ urlRedirectsCount { count } }`)).urlRedirectsCount.count).toBe(4);
    expect((await gql(m, `mutation { urlRedirectDelete(id: "${r.id}") { deletedUrlRedirectId } }`)).urlRedirectDelete.deletedUrlRedirectId).toBe(r.id);
    expect((await gql(m, `mutation { urlRedirectDelete(id: "${r.id}") { userErrors { message } } }`)).urlRedirectDelete.userErrors).toHaveLength(1);
  });

  it("changing a product handle with redirectNewHandle creates a redirect", async () => {
    const m = makeMock();
    const p = (await gql(m, `{ products(first: 1) { nodes { id handle } } }`)).products.nodes[0];
    await gql(m, `mutation { productUpdate(product: { id: "${p.id}", handle: "renamed-tee", redirectNewHandle: true }) { product { handle } } }`);
    const r = (await gql(m, `{ urlRedirects(first: 10, query: "path:/products/${p.handle}") { nodes { target } } }`)).urlRedirects.nodes;
    expect(r[0].target).toBe("/products/renamed-tee");
  });
});

describe("themes, markets and shop locales", () => {
  it("has one MAIN theme with readable files", async () => {
    const m = makeMock();
    const d = await gql(m, `{ themes(first: 5) { nodes { id name role processing files(filenames: ["layout/theme.liquid"], first: 5) { nodes { filename size body { __typename ... on OnlineStoreThemeFileBodyText { content } } } } } } }`);
    expect(d.themes.nodes).toHaveLength(1);
    expect(d.themes.nodes[0]).toMatchObject({ name: "Dawn", role: "MAIN", processing: false });
    expect(d.themes.nodes[0].files.nodes[0].body.content).toContain("content_for_layout");
    expect((await gql(m, `{ themes(first: 5, roles: [UNPUBLISHED]) { nodes { id } } }`)).themes.nodes).toEqual([]);
  });

  it("themeFilesUpsert writes a file and validates the directory", async () => {
    const m = makeMock();
    const id = (await gql(m, `{ themes(first: 1) { nodes { id } } }`)).themes.nodes[0].id;
    const ok = await gql(m, `mutation($id: ID!, $f: [OnlineStoreThemeFilesUpsertFileInput!]!) { themeFilesUpsert(themeId: $id, files: $f) { upsertedThemeFiles { filename } userErrors { message } } }`, { id, f: [{ filename: "snippets/badge.liquid", body: { type: "TEXT", value: "<span>sale</span>" } }] });
    expect(ok.themeFilesUpsert.upsertedThemeFiles).toEqual([{ filename: "snippets/badge.liquid" }]);
    const read = await gql(m, `{ theme(id: "${id}") { files(filenames: ["snippets/*"], first: 5) { nodes { filename body { ... on OnlineStoreThemeFileBodyText { content } } } } } }`);
    expect(read.theme.files.nodes[0].body.content).toBe("<span>sale</span>");
    const bad = await gql(m, `mutation($id: ID!, $f: [OnlineStoreThemeFilesUpsertFileInput!]!) { themeFilesUpsert(themeId: $id, files: $f) { userErrors { message } } }`, { id, f: [{ filename: "evil/x.liquid", body: { type: "TEXT", value: "x" } }] });
    expect(bad.themeFilesUpsert.userErrors[0].message).toMatch(/valid theme directory/);
  });

  it("lists markets and shop locales", async () => {
    const m = makeMock();
    const d = await gql(m, `{ markets(first: 5) { nodes { name handle status primary regions(first: 3) { nodes { ... on MarketRegionCountry { code } } } } } primaryMarket { name } shopLocales { locale primary published } }`);
    expect(d.markets.nodes.map((x: any) => x.name)).toEqual(["Canada", "Primary"]);
    expect(d.primaryMarket.name).toBe("Primary");
    expect(d.shopLocales[0]).toEqual({ locale: "en", primary: true, published: true });
    expect(d.markets.nodes[0].regions.nodes[0].code).toBe("CA");
  });
});

describe("translations", () => {
  it("registers a translation with the right digest and rejects wrong ones", async () => {
    const m = makeMock();
    const p = (await gql(m, `{ products(first: 2) { nodes { id } } }`)).products.nodes[1].id;
    const res = (await gql(m, `{ translatableResource(resourceId: "${p}") { resourceId translatableContent { key value digest locale } } }`)).translatableResource;
    const title = res.translatableContent.find((c: any) => c.key === "title");
    const reg = (t: any) => gql(m, `mutation($id: ID!, $t: [TranslationInput!]!) { translationsRegister(resourceId: $id, translations: $t) { translations { key locale value } userErrors { field message code } } }`, { id: p, t: [t] });
    const ok = await reg({ locale: "fr", key: "title", value: "Titre", translatableContentDigest: title.digest });
    expect(ok.translationsRegister.userErrors).toEqual([]);
    expect(ok.translationsRegister.translations[0]).toEqual({ key: "title", locale: "fr", value: "Titre" });
    const read = await gql(m, `{ translatableResource(resourceId: "${p}") { translations(locale: "fr") { key value } } product(id: "${p}") { translations(locale: "fr") { key value } } }`);
    expect(read.translatableResource.translations).toEqual([{ key: "title", value: "Titre" }]);
    expect(read.product.translations).toEqual([{ key: "title", value: "Titre" }]);
    expect((await reg({ locale: "fr", key: "title", value: "X", translatableContentDigest: "stale" })).translationsRegister.userErrors[0].code).toBe("INVALID_TRANSLATABLE_CONTENT");
    expect((await reg({ locale: "en", key: "title", value: "X", translatableContentDigest: title.digest })).translationsRegister.userErrors[0].code).toBe("INVALID_LOCALE_FOR_SHOP");
    expect((await reg({ locale: "fr", key: "nope", value: "X", translatableContentDigest: title.digest })).translationsRegister.userErrors[0].code).toBe("INVALID_KEY_FOR_MODEL");
    const rm = await gql(m, `mutation { translationsRemove(resourceId: "${p}", locales: ["fr"], translationKeys: ["title"]) { translations { key } } }`);
    expect(rm.translationsRemove.translations).toEqual([{ key: "title" }]);
  });
});

describe("metafields", () => {
  it("metafieldsSet round trip, update in place, typed validation and digest check", async () => {
    const m = makeMock();
    const p = (await gql(m, `{ products(first: 1) { nodes { id } } }`)).products.nodes[0].id;
    const set = (mf: any[]) => gql(m, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id namespace key value type compareDigest } userErrors { field message code } } }`, { m: mf });
    const a = await set([{ ownerId: p, namespace: "custom", key: "material", value: "Cotton" }]);
    expect(a.metafieldsSet.userErrors).toEqual([]);
    expect(a.metafieldsSet.metafields[0]).toMatchObject({ key: "material", value: "Cotton", type: "single_line_text_field" });
    const digest = a.metafieldsSet.metafields[0].compareDigest;
    const read = async () => (await gql(m, `{ product(id: "${p}") { metafield(namespace: "custom", key: "material") { value } metafields(first: 5) { nodes { key value } } } }`)).product;
    expect((await read()).metafield.value).toBe("Cotton");
    const b = await set([{ ownerId: p, namespace: "custom", key: "material", value: "Linen", compareDigest: digest }]);
    expect(b.metafieldsSet.metafields[0].id).toBe(a.metafieldsSet.metafields[0].id);
    expect((await read()).metafields.nodes).toEqual([{ key: "material", value: "Linen" }]);
    const stale = await set([{ ownerId: p, namespace: "custom", key: "material", value: "Silk", compareDigest: digest }]);
    expect(stale.metafieldsSet.userErrors[0].code).toBe("STALE_OBJECT");
    const bad = await set([{ ownerId: p, namespace: "custom", key: "weight_g", value: "heavy", type: "number_integer" }]);
    expect(bad.metafieldsSet.userErrors[0]).toMatchObject({ field: ["metafields", "0", "value"], code: "INVALID_VALUE" });
    const badType = await set([{ ownerId: p, namespace: "custom", key: "material", value: "1", type: "number_integer" }]);
    expect(badType.metafieldsSet.userErrors.some((e: any) => e.code === "INVALID_TYPE")).toBe(true);
    const owner = await set([{ ownerId: "gid://shopify/Product/404", namespace: "custom", key: "material", value: "x" }]);
    expect(owner.metafieldsSet.userErrors[0].field).toEqual(["metafields", "0", "ownerId"]);
    const del = await gql(m, `mutation { metafieldsDelete(metafields: [{ ownerId: "${p}", namespace: "custom", key: "material" }]) { deletedMetafields { key } } }`);
    expect(del.metafieldsDelete.deletedMetafields).toEqual([{ key: "material" }]);
    expect((await read()).metafield).toBeNull();
  });

  it("metafield definitions list and create with validation", async () => {
    const m = makeMock();
    const list = (await gql(m, `{ metafieldDefinitions(first: 10, ownerType: PRODUCT) { nodes { name key namespace type { name } } } }`)).metafieldDefinitions.nodes;
    expect(list).toEqual([{ name: "Material", key: "material", namespace: "custom", type: { name: "single_line_text_field" } }]);
    const create = (d: any) => gql(m, `mutation($d: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $d) { createdDefinition { id name key } userErrors { field message code } } }`, { d });
    const ok = await create({ name: "Care", key: "care", namespace: "custom", ownerType: "PRODUCT", type: "multi_line_text_field" });
    expect(ok.metafieldDefinitionCreate.createdDefinition.key).toBe("care");
    expect((await create({ name: "Care", key: "care", namespace: "custom", ownerType: "PRODUCT", type: "multi_line_text_field" })).metafieldDefinitionCreate.userErrors[0].code).toBe("TAKEN");
    expect((await create({ name: "Z", key: "zz", ownerType: "PRODUCT", type: "bogus_type" })).metafieldDefinitionCreate.userErrors[0].code).toBe("INVALID");
    const b = await gqlBody(m, `{ metafieldDefinitions(first: 1, ownerType: ORDER) { nodes { id } } }`);
    expect(b.errors).toBeUndefined();
  });

  it("metafieldsSet and definitions respect the owner's write/read scope", async () => {
    const m = makeMock({ scopes: ["write_products"] });
    const o = makeMock().store.list("orders")[0]!.id;
    void o;
    const id = (await gql(m, `{ products(first: 1) { nodes { id } } }`)).products.nodes[0].id;
    expect((await gql(m, `mutation { metafieldsSet(metafields: [{ ownerId: "${id}", key: "k1", namespace: "custom", value: "v", type: "single_line_text_field" }]) { userErrors { message } } }`)).metafieldsSet.userErrors).toEqual([]);
    const denied = await gqlBody(m, `{ metafieldDefinitions(first: 1, ownerType: ORDER) { nodes { id } } }`);
    expect(denied.errors[0].extensions.code).toBe("ACCESS_DENIED");
    expect(denied.errors[0].message).toContain("`read_orders`");
  });
});
