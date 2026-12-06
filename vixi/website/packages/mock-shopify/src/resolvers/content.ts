// Pages, blogs, articles, menus, redirects, themes, markets, translations, metafields.
import { createHash } from "node:crypto";
import { accessDenied, M, Q, R, type Ctx } from "../registry.js";
import { menuItem } from "../seed.js";
import { num, scopeGranted, slugify, stripHtml, type Rec } from "../util.js";
import { blank, count, has, listRoot, normTags, numId, payload, setMetafield, ue, validateMetafieldValue } from "./util.js";

/* ------------------------------ pages ------------------------------ */

const PAGE_R = ["read_online_store_pages", "read_content"], PAGE_W = ["write_online_store_pages", "write_content"];
const pubStatus = (r: Rec) => (r.isPublished ? "published" : "unpublished");
const pageAcc = { title: (p: Rec) => p.title, handle: (p: Rec) => p.handle, published_status: pubStatus, created_at: (p: Rec) => p.createdAt, updated_at: (p: Rec) => p.updatedAt };
Q("pages", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("pages"), pageAcc, (p) => [p.title, p.body], { TITLE: (p) => p.title.toLowerCase(), UPDATED_AT: (p) => p.updatedAt }), PAGE_R);
Q("page", (_s, a, ctx) => ctx.store.get("pages", a.id) ?? null, PAGE_R);
Q("pagesCount", (_s, a, ctx) => count(ctx.store.list("pages").length, a), PAGE_R);
M("pageCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.page as Rec;
  if (blank(inp.title)) return payload({ page: null }, [ue(["page", "title"], "Title can't be blank", "BLANK")]);
  if (inp.handle && st.list("pages").some((p) => p.handle === inp.handle)) return payload({ page: null }, [ue(["page", "handle"], "Handle has already been taken", "TAKEN")]);
  const at = st.stamp();
  const published = inp.isPublished ?? true;
  const body = inp.body ?? "";
  const p = st.put("pages", {
    __typename: "Page", id: st.newId("Page"), title: inp.title, handle: st.uniqueHandle("pages", inp.handle ?? slugify(inp.title)), body, bodySummary: stripHtml(body).slice(0, 150), isPublished: published,
    publishedAt: published ? inp.publishDate ?? at : null, createdAt: at, updatedAt: at, templateSuffix: inp.templateSuffix ?? null,
  });
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, p.id, m.namespace ?? "custom", m.key, m.value, m.type);
  return payload({ page: p });
}, PAGE_W);
M("pageUpdate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.page as Rec;
  const p = st.get("pages", a.id);
  if (!p) return payload({ page: null }, [ue(["id"], "Page does not exist", "NOT_FOUND")]);
  if (has(inp, "title") && blank(inp.title)) return payload({ page: null }, [ue(["page", "title"], "Title can't be blank", "BLANK")]);
  if (inp.handle && inp.handle !== p.handle && st.list("pages").some((x) => x.handle === inp.handle)) return payload({ page: null }, [ue(["page", "handle"], "Handle has already been taken", "TAKEN")]);
  const old = p.handle;
  if (has(inp, "title")) p.title = inp.title;
  if (has(inp, "body")) { p.body = inp.body ?? ""; p.bodySummary = stripHtml(p.body).slice(0, 150); }
  if (inp.handle) p.handle = inp.handle;
  if (has(inp, "isPublished")) { p.isPublished = !!inp.isPublished; p.publishedAt = inp.isPublished ? p.publishedAt ?? st.stamp() : null; }
  if (has(inp, "templateSuffix")) p.templateSuffix = inp.templateSuffix;
  if (inp.redirectNewHandle && p.handle !== old) st.put("redirects", { __typename: "UrlRedirect", id: st.newId("UrlRedirect"), path: `/pages/${old}`, target: `/pages/${p.handle}` });
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, p.id, m.namespace ?? "custom", m.key, m.value, m.type);
  p.updatedAt = st.stamp();
  return payload({ page: p });
}, PAGE_W);
M("pageDelete", (_s, a, ctx) => {
  if (!ctx.store.get("pages", a.id)) return payload({ deletedPageId: null }, [ue(["id"], "Page does not exist", "NOT_FOUND")]);
  ctx.store.remove("pages", a.id);
  return payload({ deletedPageId: a.id });
}, PAGE_W);

/* ------------------------------ blogs & articles ------------------------------ */

const CONT_R = ["read_content", "read_online_store_pages"], CONT_W = ["write_content", "write_online_store_pages"];
Q("blogs", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("blogs"), { title: (b: Rec) => b.title, handle: (b: Rec) => b.handle, created_at: (b: Rec) => b.createdAt }, (b) => [b.title], { TITLE: (b) => b.title.toLowerCase(), HANDLE: (b) => b.handle }), CONT_R);
Q("blog", (_s, a, ctx) => ctx.store.get("blogs", a.id) ?? null, CONT_R);
Q("blogsCount", (_s, a, ctx) => count(ctx.store.list("blogs").length, a), CONT_R);
const artAcc = (ctx: Ctx) => ({
  title: (x: Rec) => x.title, handle: (x: Rec) => x.handle, tag: (x: Rec) => x.tags, blog_id: (x: Rec) => x.blogId.split("/").pop(), author: (x: Rec) => x.author?.name, published_status: pubStatus,
  created_at: (x: Rec) => x.createdAt, updated_at: (x: Rec) => x.updatedAt, published_at: (x: Rec) => x.publishedAt, _: () => ctx,
});
Q("articles", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("articles"), artAcc(ctx), (x) => [x.title, x.body], { TITLE: (x) => x.title.toLowerCase(), PUBLISHED_AT: (x) => x.publishedAt ?? "", UPDATED_AT: (x) => x.updatedAt ?? "" }), CONT_R);
Q("article", (_s, a, ctx) => ctx.store.get("articles", a.id) ?? null, CONT_R);
R("Article.blog", (x, _a, ctx) => ctx.store.get("blogs", x.blogId));
R("Blog.articles", (b, _a, ctx) => ctx.store.list("articles").filter((x) => x.blogId === b.id));
R("Blog.articlesCount", (b, _a, ctx) => count(ctx.store.list("articles").filter((x) => x.blogId === b.id).length, {}));

M("blogCreate", (_s, a, ctx) => {
  const inp = a.blog as Rec, st = ctx.store;
  if (blank(inp.title)) return payload({ blog: null }, [ue(["blog", "title"], "Title can't be blank", "BLANK")]);
  const at = st.stamp();
  return payload({ blog: st.put("blogs", { __typename: "Blog", id: st.newId("Blog"), title: inp.title, handle: st.uniqueHandle("blogs", inp.handle ?? slugify(inp.title)), commentPolicy: inp.commentPolicy ?? "MODERATED", createdAt: at, updatedAt: at, tags: [], templateSuffix: inp.templateSuffix ?? null }) });
}, CONT_W);
M("blogDelete", (_s, a, ctx) => {
  if (!ctx.store.get("blogs", a.id)) return payload({ deletedBlogId: null }, [ue(["id"], "Blog does not exist", "NOT_FOUND")]);
  ctx.store.remove("blogs", a.id);
  for (const x of ctx.store.list("articles")) if (x.blogId === a.id) ctx.store.remove("articles", x.id);
  return payload({ deletedBlogId: a.id });
}, CONT_W);

function authorOf(inp: Rec | null | undefined, fallback?: Rec): Rec | undefined {
  if (!inp) return fallback;
  return { __typename: "ArticleAuthor", name: inp.name ?? fallback?.name ?? "Staff" };
}
M("articleCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.article as Rec;
  const errs: Rec[] = [];
  if (blank(inp.title)) errs.push(ue(["article", "title"], "Title can't be blank", "BLANK"));
  if (!inp.author || (blank(inp.author.name) && !inp.author.userId)) errs.push(ue(["article", "author"], "Author can't be blank", "AUTHOR_FIELD_REQUIRED"));
  let blog = inp.blogId ? st.get("blogs", inp.blogId) : undefined;
  if (inp.blogId && !blog) errs.push(ue(["article", "blogId"], "Blog does not exist", "NOT_FOUND"));
  if (!inp.blogId && !a.blog) errs.push(ue(["article", "blogId"], "Blog is required (blogId or blog)", "BLOG_REFERENCE_REQUIRED"));
  if (errs.length) return payload({ article: null }, errs);
  if (!blog && a.blog) blog = st.list("blogs").find((b) => b.title === a.blog.title) ?? st.put("blogs", { __typename: "Blog", id: st.newId("Blog"), title: a.blog.title, handle: st.uniqueHandle("blogs", slugify(a.blog.title)), commentPolicy: "MODERATED", createdAt: st.stamp(), updatedAt: st.stamp(), tags: [], templateSuffix: null });
  const at = st.stamp();
  const published = inp.isPublished ?? false;
  const body = inp.body ?? "";
  const handle = (() => { const base = inp.handle ?? slugify(inp.title); const used = new Set(st.list("articles").filter((x) => x.blogId === blog!.id).map((x) => x.handle)); if (!used.has(base)) return base; for (let i = 1; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`; })();
  const x = st.put("articles", {
    __typename: "Article", id: st.newId("Article"), blogId: blog!.id, title: inp.title, handle, body, summary: inp.summary ?? null, isPublished: published, publishedAt: published ? inp.publishDate ?? at : null, createdAt: at, updatedAt: at,
    tags: normTags(inp.tags), author: authorOf(inp.author), image: inp.image ? { __typename: "Image", url: inp.image.url ?? "", altText: inp.image.altText ?? null } : null, templateSuffix: inp.templateSuffix ?? null,
  });
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, x.id, m.namespace ?? "custom", m.key, m.value, m.type);
  return payload({ article: x });
}, CONT_W);
M("articleUpdate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.article as Rec;
  const x = st.get("articles", a.id);
  if (!x) return payload({ article: null }, [ue(["id"], "Article does not exist", "NOT_FOUND")]);
  if (has(inp, "title") && blank(inp.title)) return payload({ article: null }, [ue(["article", "title"], "Title can't be blank", "BLANK")]);
  if (inp.blogId) { if (!st.get("blogs", inp.blogId)) return payload({ article: null }, [ue(["article", "blogId"], "Blog does not exist", "NOT_FOUND")]); x.blogId = inp.blogId; }
  for (const k of ["title", "summary", "templateSuffix"]) if (has(inp, k)) x[k] = inp[k];
  if (has(inp, "body")) x.body = inp.body ?? "";
  if (inp.handle) x.handle = inp.handle;
  if (has(inp, "tags")) x.tags = normTags(inp.tags);
  if (inp.author) x.author = authorOf(inp.author, x.author);
  if (has(inp, "isPublished")) { x.isPublished = !!inp.isPublished; x.publishedAt = inp.isPublished ? x.publishedAt ?? st.stamp() : null; }
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, x.id, m.namespace ?? "custom", m.key, m.value, m.type);
  x.updatedAt = st.stamp();
  return payload({ article: x });
}, CONT_W);
M("articleDelete", (_s, a, ctx) => {
  if (!ctx.store.get("articles", a.id)) return payload({ deletedArticleId: null }, [ue(["id"], "Article does not exist", "NOT_FOUND")]);
  ctx.store.remove("articles", a.id);
  return payload({ deletedArticleId: a.id });
}, CONT_W);

/* ------------------------------ menus ------------------------------ */

const NAV_R = ["read_online_store_navigation", "read_content"], NAV_W = ["write_online_store_navigation", "write_content"];
Q("menus", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("menus"), { title: (m: Rec) => m.title, handle: (m: Rec) => m.handle }, (m) => [m.title], { TITLE: (m) => m.title.toLowerCase() }), NAV_R);
Q("menu", (_s, a, ctx) => ctx.store.get("menus", a.id) ?? null, NAV_R);
R("Menu.items", (m, a) => (a.limit != null ? m.items.slice(0, a.limit) : m.items));
const RESOURCE_TYPES: Record<string, string> = { COLLECTION: "collections", PAGE: "pages", PRODUCT: "products", BLOG: "blogs", ARTICLE: "articles" };
function buildItems(ctx: Ctx, items: Rec[], errs: Rec[], path: Array<string | number>): Rec[] {
  return items.map((it, i) => {
    const here = [...path, i];
    if (blank(it.title)) errs.push(ue(["items", ...here, "title"], "Title can't be blank", "BLANK"));
    if (it.type === "HTTP" && blank(it.url)) errs.push(ue(["items", ...here, "url"], "Url can't be blank", "BLANK"));
    const tbl = RESOURCE_TYPES[it.type];
    let url = it.url ?? null;
    if (tbl) {
      const r = it.resourceId ? ctx.store.get(tbl as any, it.resourceId) : undefined;
      if (!r) errs.push(ue(["items", ...here, "resourceId"], "Resource does not exist", "INVALID"));
      else url = `/${tbl === "pages" ? "pages" : tbl}/${r.handle}`;
    }
    return { __typename: "MenuItem", id: it.id ?? ctx.store.newId("MenuItem"), title: it.title, type: it.type, url, resourceId: it.resourceId ?? null, tags: it.tags ?? [], items: buildItems(ctx, it.items ?? [], errs, [...here, "items"]) };
  });
}
M("menuUpdate", (_s, a, ctx) => {
  const m = ctx.store.get("menus", a.id);
  if (!m) return payload({ menu: null }, [ue(["id"], "Menu does not exist", "NOT_FOUND")]);
  const errs: Rec[] = [];
  if (blank(a.title)) errs.push(ue(["title"], "Title can't be blank", "BLANK"));
  if (m.isDefault && a.handle && a.handle !== m.handle) errs.push(ue(["handle"], "Default menu handle can't be changed", "NOT_FOUND"));
  const items = buildItems(ctx, a.items, errs, []);
  if (errs.length) return payload({ menu: null }, errs);
  m.title = a.title; m.items = items;
  if (a.handle) m.handle = a.handle;
  return payload({ menu: m });
}, NAV_W);
M("menuCreate", (_s, a, ctx) => {
  const errs: Rec[] = [];
  if (blank(a.title)) errs.push(ue(["title"], "Title can't be blank", "BLANK"));
  if (blank(a.handle)) errs.push(ue(["handle"], "Handle can't be blank", "BLANK"));
  const items = buildItems(ctx, a.items, errs, []);
  if (errs.length) return payload({ menu: null }, errs);
  return payload({ menu: ctx.store.put("menus", { __typename: "Menu", id: ctx.store.newId("Menu"), title: a.title, handle: a.handle, isDefault: false, items }) });
}, NAV_W);
M("menuDelete", (_s, a, ctx) => {
  const m = ctx.store.get("menus", a.id);
  if (!m) return payload({ deletedMenuId: null }, [ue(["id"], "Menu does not exist", "NOT_FOUND")]);
  if (m.isDefault) return payload({ deletedMenuId: null }, [ue(["id"], "Default menus can't be deleted", "UNABLE_TO_DELETE_DEFAULT_MENU")]);
  ctx.store.remove("menus", a.id);
  return payload({ deletedMenuId: a.id });
}, NAV_W);
void menuItem;

/* ------------------------------ url redirects ------------------------------ */

Q("urlRedirects", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("redirects"), { path: (r: Rec) => r.path, target: (r: Rec) => r.target }, (r) => [r.path, r.target], { PATH: (r) => r.path, ID: (r) => Number(numId(r.id)) }), NAV_R);
Q("urlRedirect", (_s, a, ctx) => ctx.store.get("redirects", a.id) ?? null, NAV_R);
Q("urlRedirectsCount", (_s, a, ctx) => count(ctx.store.list("redirects").length, a), NAV_R);
function redirectErrors(ctx: Ctx, inp: Rec, self?: Rec): Rec[] {
  const errs: Rec[] = [];
  const path = has(inp, "path") ? inp.path : self?.path, target = has(inp, "target") ? inp.target : self?.target;
  if (blank(path)) errs.push(ue(["urlRedirect", "path"], "Path can't be blank", "BLANK"));
  else if (!String(path).startsWith("/")) errs.push(ue(["urlRedirect", "path"], "Path must start with /", "INVALID"));
  else if (ctx.store.list("redirects").some((r) => r.id !== self?.id && r.path === path)) errs.push(ue(["urlRedirect", "path"], "Path has already been taken", "TAKEN"));
  if (blank(target)) errs.push(ue(["urlRedirect", "target"], "Target can't be blank", "BLANK"));
  if (path && path === target) errs.push(ue(["urlRedirect", "target"], "Target can't be the same as the path", "INVALID"));
  return errs;
}
M("urlRedirectCreate", (_s, a, ctx) => {
  const errs = redirectErrors(ctx, a.urlRedirect);
  if (errs.length) return payload({ urlRedirect: null }, errs);
  return payload({ urlRedirect: ctx.store.put("redirects", { __typename: "UrlRedirect", id: ctx.store.newId("UrlRedirect"), path: a.urlRedirect.path, target: a.urlRedirect.target }) });
}, NAV_W);
M("urlRedirectUpdate", (_s, a, ctx) => {
  const r = ctx.store.get("redirects", a.id);
  if (!r) return payload({ urlRedirect: null }, [ue(["id"], "Redirect does not exist", "DOES_NOT_EXIST")]);
  const errs = redirectErrors(ctx, a.urlRedirect, r);
  if (errs.length) return payload({ urlRedirect: null }, errs);
  if (has(a.urlRedirect, "path")) r.path = a.urlRedirect.path;
  if (has(a.urlRedirect, "target")) r.target = a.urlRedirect.target;
  return payload({ urlRedirect: r });
}, NAV_W);
M("urlRedirectDelete", (_s, a, ctx) => {
  if (!ctx.store.get("redirects", a.id)) return payload({ deletedUrlRedirectId: null }, [ue(["id"], "Redirect does not exist", "DOES_NOT_EXIST")]);
  ctx.store.remove("redirects", a.id);
  return payload({ deletedUrlRedirectId: a.id });
}, NAV_W);

/* ------------------------------ themes ------------------------------ */

Q("themes", (_s, a, ctx) => ctx.store.list("themes").filter((t) => (!a.roles || a.roles.includes(t.role)) && (!a.names || a.names.includes(t.name))), ["read_themes"]);
Q("theme", (_s, a, ctx) => ctx.store.get("themes", a.id) ?? null, ["read_themes"]);
R("OnlineStoreTheme.files", (t, a) => (a.filenames ? t.files.filter((f: Rec) => a.filenames.some((n: string) => n === f.filename || (n.endsWith("*") && f.filename.startsWith(n.slice(0, -1))))) : t.files));
R("OnlineStoreThemeFile.createdAt", (f, _a, ctx) => f.createdAt ?? ctx.store.stamp());
R("OnlineStoreThemeFile.updatedAt", (f, _a, ctx) => f.updatedAt ?? ctx.store.stamp());
M("themeFilesUpsert", (_s, a, ctx) => {
  const t = ctx.store.get("themes", a.themeId);
  if (!t) return payload({ upsertedThemeFiles: null, job: null }, [ue(["themeId"], "Theme does not exist", "NOT_FOUND")]);
  const errs: Rec[] = [];
  const done: Rec[] = [];
  (a.files as Rec[]).forEach((f, i) => {
    if (!/^(assets|config|layout|locales|sections|snippets|templates)\//.test(f.filename)) { errs.push(ue(["files", i, "filename"], "Filename must start with a valid theme directory", "FILE_VALIDATION_ERROR")); return; }
    const content = f.body.value ?? "";
    const existing = t.files.find((x: Rec) => x.filename === f.filename);
    const rec = { __typename: "OnlineStoreThemeFile", filename: f.filename, size: content.length, checksumMd5: createHash("md5").update(content).digest("hex"), contentType: "text/plain", createdAt: existing?.createdAt ?? ctx.store.stamp(), updatedAt: ctx.store.stamp(), body: { __typename: "OnlineStoreThemeFileBodyText", content } };
    if (existing) Object.assign(existing, rec); else t.files.push(rec);
    done.push({ __typename: "OnlineStoreThemeFileOperationResult", filename: f.filename });
  });
  t.updatedAt = ctx.store.stamp();
  return payload({ upsertedThemeFiles: errs.length ? null : done, job: null }, errs);
}, ["write_themes"]);
M("themeFilesDelete", (_s, a, ctx) => {
  const t = ctx.store.get("themes", a.themeId);
  if (!t) return payload({ deletedThemeFiles: null }, [ue(["themeId"], "Theme does not exist", "NOT_FOUND")]);
  const gone = (a.files as string[]).filter((n) => t.files.some((f: Rec) => f.filename === n));
  t.files = t.files.filter((f: Rec) => !gone.includes(f.filename));
  return payload({ deletedThemeFiles: gone.map((filename) => ({ __typename: "OnlineStoreThemeFileOperationResult", filename })) });
}, ["write_themes"]);

/* ------------------------------ markets ------------------------------ */

Q("markets", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("markets"), { name: (m: Rec) => m.name, handle: (m: Rec) => m.handle, status: (m: Rec) => m.status }, (m) => [m.name], { NAME: (m) => m.name.toLowerCase() }, "NAME"), ["read_markets"]);
Q("market", (_s, a, ctx) => ctx.store.get("markets", a.id) ?? null, ["read_markets"]);
Q("primaryMarket", (_s, _a, ctx) => ctx.store.list("markets").find((m) => m.primary) ?? null, ["read_markets"]);

/* ------------------------------ translations ------------------------------ */

const LOCALES = [{ locale: "en", name: "English", primary: true, published: true }, { locale: "fr", name: "French", primary: false, published: true }, { locale: "de", name: "German", primary: false, published: true }, { locale: "es", name: "Spanish", primary: false, published: false }];
Q("shopLocales", (_s, a) => LOCALES.filter((l) => !a.published || l.published).map((l) => ({ __typename: "ShopLocale", ...l, marketWebPresences: [] })), ["read_locales"]);
const TR_TYPES: Record<string, { table: any; fields: Array<[string, string, (r: Rec) => string | null, string]> }> = {
  PRODUCT: { table: "products", fields: [["title", "SINGLE_LINE_TEXT_FIELD", (r) => r.title, "title"], ["body_html", "HTML", (r) => r.descriptionHtml, "descriptionHtml"], ["handle", "URI", (r) => r.handle, "handle"], ["product_type", "SINGLE_LINE_TEXT_FIELD", (r) => r.productType, "productType"], ["meta_title", "SINGLE_LINE_TEXT_FIELD", (r) => r.seo?.title ?? null, "seo.title"], ["meta_description", "MULTI_LINE_TEXT_FIELD", (r) => r.seo?.description ?? null, "seo.description"]] },
  COLLECTION: { table: "collections", fields: [["title", "SINGLE_LINE_TEXT_FIELD", (r) => r.title, "title"], ["body_html", "HTML", (r) => r.descriptionHtml, "descriptionHtml"], ["handle", "URI", (r) => r.handle, "handle"]] },
  ONLINE_STORE_PAGE: { table: "pages", fields: [["title", "SINGLE_LINE_TEXT_FIELD", (r) => r.title, "title"], ["body_html", "HTML", (r) => r.body, "body"], ["handle", "URI", (r) => r.handle, "handle"]] },
  ONLINE_STORE_ARTICLE: { table: "articles", fields: [["title", "SINGLE_LINE_TEXT_FIELD", (r) => r.title, "title"], ["body_html", "HTML", (r) => r.body, "body"], ["summary_html", "HTML", (r) => r.summary, "summary"], ["handle", "URI", (r) => r.handle, "handle"]] },
  ONLINE_STORE_BLOG: { table: "blogs", fields: [["title", "SINGLE_LINE_TEXT_FIELD", (r) => r.title, "title"], ["handle", "URI", (r) => r.handle, "handle"]] },
};
const TR_BY_GID: Record<string, string> = { Product: "PRODUCT", Collection: "COLLECTION", Page: "ONLINE_STORE_PAGE", Article: "ONLINE_STORE_ARTICLE", Blog: "ONLINE_STORE_BLOG" };
const digest = (v: string | null) => createHash("sha256").update(v ?? "").digest("hex");
function translatable(ctx: Ctx, id: string): Rec | null {
  const t = TR_BY_GID[ctx.store.typeOf(id) ?? ""];
  const rec = t ? ctx.store.byGid(id) : undefined;
  if (!t || !rec) return null;
  return { __typename: "TranslatableResource", resourceId: id, id, resourceType: t, content: TR_TYPES[t]!.fields.filter(([, , get]) => get(rec) != null && get(rec) !== "").map(([key, type, get]) => ({ __typename: "TranslatableContent", key, type, value: get(rec), digest: digest(get(rec)), locale: "en" })) };
}
Q("translatableResource", (_s, a, ctx) => translatable(ctx, a.resourceId), ["read_translations"]);
Q("translatableResources", (_s, a, ctx) => { const def = TR_TYPES[a.resourceType]; return def ? ctx.store.list(def.table).map((r) => translatable(ctx, r.id)!) : []; }, ["read_translations"]);
R("TranslatableResource.translatableContent", (r) => r.content);
R("TranslatableResource.translations", (r, a, ctx) => ctx.store.translations.filter((t) => t.resourceId === r.resourceId && t.locale === a.locale).map((t) => ({ __typename: "Translation", key: t.key, locale: t.locale, value: t.value, outdated: false, updatedAt: t.updatedAt, market: null })));
for (const t of ["Product", "Collection", "Page", "Article", "Blog", "Menu", "ProductVariant", "OnlineStoreTheme", "Shop"]) {
  R(`${t}.translations`, (r, a, ctx) => ctx.store.translations.filter((x) => x.resourceId === r.id && x.locale === a.locale).map((x) => ({ __typename: "Translation", key: x.key, locale: x.locale, value: x.value, outdated: false, updatedAt: x.updatedAt, market: null })));
}
M("translationsRegister", (_s, a, ctx) => {
  const res = translatable(ctx, a.resourceId);
  if (!res) return payload({ translations: null }, [ue(["resourceId"], "Resource does not exist", "RESOURCE_NOT_FOUND")]);
  const errs: Rec[] = [];
  (a.translations as Rec[]).forEach((t, i) => {
    const loc = LOCALES.find((l) => l.locale === t.locale);
    if (!loc || loc.primary) errs.push(ue(["translations", i, "locale"], loc?.primary ? "Locale is the primary locale and can't be translated" : "Locale is not a shop locale", "INVALID_LOCALE_FOR_SHOP"));
    const c = res.content.find((x: Rec) => x.key === t.key);
    if (!c) errs.push(ue(["translations", i, "key"], `Key ${t.key} is not a valid translatable field`, "INVALID_KEY_FOR_MODEL"));
    else if (c.digest !== t.translatableContentDigest) errs.push(ue(["translations", i, "translatableContentDigest"], "Translatable content hash is invalid", "INVALID_TRANSLATABLE_CONTENT"));
    if (blank(t.value)) errs.push(ue(["translations", i, "value"], "Value can't be blank", "FAILS_RESOURCE_VALIDATION"));
  });
  if (errs.length) return payload({ translations: null }, errs);
  const out = (a.translations as Rec[]).map((t) => {
    ctx.store.translations = ctx.store.translations.filter((x) => !(x.resourceId === a.resourceId && x.locale === t.locale && x.key === t.key));
    const rec = { resourceId: a.resourceId, locale: t.locale, key: t.key, value: t.value, market: null, updatedAt: ctx.store.stamp() };
    ctx.store.translations.push(rec);
    return { __typename: "Translation", key: rec.key, locale: rec.locale, value: rec.value, outdated: false, updatedAt: rec.updatedAt, market: null };
  });
  return payload({ translations: out });
}, ["write_translations"]);
M("translationsRemove", (_s, a, ctx) => {
  if (!translatable(ctx, a.resourceId)) return payload({ translations: null }, [ue(["resourceId"], "Resource does not exist", "RESOURCE_NOT_FOUND")]);
  const gone = ctx.store.translations.filter((x) => x.resourceId === a.resourceId && a.locales.includes(x.locale) && a.translationKeys.includes(x.key));
  ctx.store.translations = ctx.store.translations.filter((x) => !gone.includes(x));
  return payload({ translations: gone.map((x) => ({ __typename: "Translation", key: x.key, locale: x.locale, value: x.value, outdated: false, updatedAt: x.updatedAt, market: null })) });
}, ["write_translations"]);

/* ------------------------------ metafields ------------------------------ */

const OWNER_READ: Record<string, string> = { Product: "read_products", ProductVariant: "read_products", Collection: "read_products", Order: "read_orders", Customer: "read_customers", DraftOrder: "read_draft_orders", Location: "read_locations", Page: "read_online_store_pages", Article: "read_content", Blog: "read_content", Market: "read_markets" };
const OWNER_TYPE_READ: Record<string, string> = { PRODUCT: "read_products", PRODUCTVARIANT: "read_products", COLLECTION: "read_products", ORDER: "read_orders", CUSTOMER: "read_customers", DRAFTORDER: "read_draft_orders", LOCATION: "read_locations", PAGE: "read_online_store_pages", ARTICLE: "read_content", BLOG: "read_content" };
const write = (r: string) => r.replace("read_", "write_");
const mfGid = (m: Rec) => ({ ...m, __typename: "Metafield" });
for (const t of [...Object.keys(OWNER_READ), "Shop", "DiscountCodeNode", "DiscountAutomaticNode"]) {
  R(`${t}.metafield`, (r, a, ctx) => { const m = ctx.store.metafieldsOf(r.id).find((x) => x.namespace === (a.namespace ?? "custom") && x.key === a.key); return m ? mfGid(m) : null; });
  R(`${t}.metafields`, (r, a, ctx) => ctx.store.metafieldsOf(r.id).filter((x) => (!a.namespace || x.namespace === a.namespace) && (!a.keys || a.keys.includes(x.key))).map(mfGid));
}
R("Metafield.owner", (m, _a, ctx) => ctx.store.byGid(m.ownerId) ?? null);
R("Metafield.definition", (m, _a, ctx) => ctx.store.list("metafieldDefinitions").find((d) => d.namespace === m.namespace && d.key === m.key) ?? null);
R("Metafield.ownerType", (m, _a, ctx) => ({ ProductVariant: "PRODUCTVARIANT", DraftOrder: "DRAFTORDER" } as Record<string, string>)[ctx.store.typeOf(m.ownerId) ?? ""] ?? (ctx.store.typeOf(m.ownerId) ?? "").toUpperCase());

M("metafieldsSet", (_s, a, ctx) => {
  const st = ctx.store;
  const inputs = a.metafields as Rec[];
  if (inputs.length > 25) return payload({ metafields: null }, [ue(["metafields"], "Too many metafields: maximum of 25 inputs allowed", "LESS_THAN_OR_EQUAL_TO")]);
  const errs: Rec[] = [];
  inputs.forEach((m, i) => {
    const owner = st.byGid(m.ownerId);
    const type = st.typeOf(m.ownerId) ?? "";
    if (!owner) { errs.push(ue(["metafields", i, "ownerId"], "Owner does not exist", "INVALID")); return; }
    const need = OWNER_READ[type];
    if (need && !scopeGranted(ctx.scopes, write(need))) throw accessDenied("metafieldsSet", [write(need)]);
    const ns = m.namespace ?? "custom";
    const def = st.list("metafieldDefinitions").find((d) => d.namespace === ns && d.key === m.key);
    const mtype = m.type ?? def?.type?.name ?? st.metafieldsOf(m.ownerId).find((x) => x.namespace === ns && x.key === m.key)?.type;
    if (!mtype) { errs.push(ue(["metafields", i, "type"], "Type can't be blank", "BLANK")); return; }
    if (def && m.type && def.type.name !== m.type) errs.push(ue(["metafields", i, "type"], `Type must be ${def.type.name} to match the metafield definition`, "INVALID_TYPE"));
    const bad = validateMetafieldValue(mtype, m.value);
    if (bad) errs.push(ue(["metafields", i, "value"], bad, "INVALID_VALUE"));
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(m.key)) errs.push(ue(["metafields", i, "key"], "Key is invalid: use 2-64 letters, numbers, hyphens or underscores", "INVALID"));
    const ex = st.metafieldsOf(m.ownerId).find((x) => x.namespace === ns && x.key === m.key);
    if (m.compareDigest && ex && ex.compareDigest !== m.compareDigest) errs.push(ue(["metafields", i, "compareDigest"], "The resource has been updated since it was loaded. Try again with an updated compareDigest value.", "STALE_OBJECT"));
  });
  if (errs.length) return payload({ metafields: [] }, errs);
  return payload({ metafields: inputs.map((m) => mfGid(setMetafield(st, m.ownerId, m.namespace ?? "custom", m.key, m.value, m.type))) });
});
M("metafieldsDelete", (_s, a, ctx) => {
  const deleted: Rec[] = [];
  for (const m of a.metafields as Rec[]) {
    const ex = ctx.store.metafieldsOf(m.ownerId).find((x) => x.namespace === m.namespace && x.key === m.key);
    if (ex) { ctx.store.remove("metafields", ex.id); deleted.push({ __typename: "MetafieldIdentifier", key: m.key, namespace: m.namespace, ownerId: m.ownerId }); } else deleted.push(null as any);
  }
  return payload({ deletedMetafields: deleted });
});
Q("metafieldDefinitions", (_s, a, ctx, info) => {
  const need = OWNER_TYPE_READ[a.ownerType];
  if (need && !scopeGranted(ctx.scopes, need)) throw accessDenied("metafieldDefinitions", [need]);
  return listRoot(ctx, info, a, ctx.store.list("metafieldDefinitions").filter((d) => d.ownerType === a.ownerType && (!a.namespace || d.namespace === a.namespace) && (!a.key || d.key === a.key)),
    { key: (d: Rec) => d.key, namespace: (d: Rec) => d.namespace, type: (d: Rec) => d.type.name }, (d) => [d.name, d.key], { NAME: (d) => d.name, PINNED_POSITION: (d) => d.pinnedPosition ?? 0 });
});
Q("metafieldDefinition", (_s, a, ctx) => ctx.store.get("metafieldDefinitions", a.id) ?? null);
R("MetafieldDefinition.metafieldsCount", (d, _a, ctx) => ctx.store.list("metafields").filter((m) => m.namespace === d.namespace && m.key === d.key).length);
R("MetafieldDefinition.metafields", (d, _a, ctx) => ctx.store.list("metafields").filter((m) => m.namespace === d.namespace && m.key === d.key).map(mfGid));
R("MetafieldDefinition.access", () => ({ __typename: "MetafieldAccess", admin: "PUBLIC_READ_WRITE", storefront: "NONE", customerAccount: "NONE" }));
R("MetafieldDefinition.capabilities", () => ({ __typename: "MetafieldCapabilities", smartCollectionCondition: { __typename: "MetafieldCapabilitySmartCollectionCondition", enabled: false, eligible: true }, adminFilterable: { __typename: "MetafieldCapabilityAdminFilterable", enabled: false, eligible: true, status: "NOT_FILTERABLE" }, onlineStoreSearchable: null }));
const MF_TYPES = new Set(["single_line_text_field", "multi_line_text_field", "number_integer", "number_decimal", "boolean", "date", "date_time", "json", "url", "color", "rating", "weight", "dimension", "volume", "money", "rich_text_field", "product_reference", "variant_reference", "collection_reference", "customer_reference", "page_reference", "file_reference", "link"]);
M("metafieldDefinitionCreate", (_s, a, ctx) => {
  const d = a.definition as Rec;
  const errs: Rec[] = [];
  const ns = d.namespace ?? "custom";
  if (blank(d.name)) errs.push(ue(["definition", "name"], "Name can't be blank", "BLANK"));
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(d.key)) errs.push(ue(["definition", "key"], "Key is invalid: use 2-64 letters, numbers, hyphens or underscores", "INVALID"));
  const base = String(d.type).replace(/^list\./, "");
  if (!MF_TYPES.has(base)) errs.push(ue(["definition", "type"], `Type name ${d.type} is not a valid type`, "INVALID"));
  if (ctx.store.list("metafieldDefinitions").some((x) => x.ownerType === d.ownerType && x.namespace === ns && x.key === d.key)) errs.push(ue(["definition", "key"], `Key is in use for ${d.ownerType} metafields on the \`${ns}\` namespace.`, "TAKEN"));
  if (errs.length) return payload({ createdDefinition: null }, errs);
  return payload({ createdDefinition: ctx.store.put("metafieldDefinitions", { __typename: "MetafieldDefinition", id: ctx.store.newId("MetafieldDefinition"), name: d.name, namespace: ns, key: d.key, ownerType: d.ownerType, description: d.description ?? null, type: { __typename: "MetafieldDefinitionType", name: d.type, category: "TEXT" }, pinnedPosition: null, validations: [], useAsCollectionCondition: false, validationStatus: "ALL_VALID" }) });
});
M("metafieldDefinitionDelete", (_s, a, ctx) => {
  if (!ctx.store.get("metafieldDefinitions", a.id)) return payload({ deletedDefinitionId: null }, [ue(["id"], "Definition not found.", "NOT_FOUND")]);
  ctx.store.remove("metafieldDefinitions", a.id);
  return payload({ deletedDefinitionId: a.id });
});
export const _x = { num };
