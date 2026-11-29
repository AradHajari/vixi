# Translations, SEO & URL redirects

- **Translations**: enable locale (`markets.md`) -> read `translatableContent` (`digest`) -> `translationsRegister` with matching `translatableContentDigest` (source edits invalidate digest -> re-read) -> verify. Optional `marketId` scopes to market. Keys: `title|body_html|meta_title|meta_description|handle`. Keep brand names; confirm before translating SKUs/sizes/proper names.
- **SEO**: set `seo{title description}` (~60 char title, 150-160 char description, unique, product facts only) via update mutations. On `handle` edits, pass `redirectNewHandle:true` or add a redirect.
- **Redirects**: `path`=shop-relative (`/old-page`), `target`=path/URL; 1 per path.

```graphql
query TranslatableProduct($id:ID!,$locale:String!){translatableResource(resourceId:$id){resourceId translatableContent{key value digest locale type}translations(locale:$locale){key value locale outdated}}}
mutation SaveTranslations($resourceId:ID!,$translations:[TranslationInput!]!){translationsRegister(resourceId:$resourceId,translations:$translations){translations{key value locale}userErrors{field message code}}}
# tr: {"resourceId":"gid://shopify/Product/1","translations":[{"locale":"fr","key":"title","value":"Chemise en lin","translatableContentDigest":"abc123"}]}
query UntranslatedProducts($locale:String!,$after:String){translatableResources(resourceType:PRODUCT,first:50,after:$after){pageInfo{hasNextPage endCursor}nodes{resourceId translations(locale:$locale){key}translatableContent{key value}}}}
query SeoAudit($after:String){products(first:100,after:$after,query:"status:active"){pageInfo{hasNextPage endCursor}nodes{id title handle seo{title description}descriptionHtml featuredMedia{alt}}}}
query ListRedirects($q:String){urlRedirectsCount(query:$q){count}urlRedirects(first:50,query:$q){nodes{id path target}}}
mutation CreateRedirect($urlRedirect:UrlRedirectInput!){urlRedirectCreate(urlRedirect:$urlRedirect){urlRedirect{id path target}userErrors{field message}}}
# redir: {"urlRedirect":{"path":"/products/old-shirt","target":"/products/linen-shirt"}}
mutation UpdateRedirect($id:ID!,$urlRedirect:UrlRedirectInput!){urlRedirectUpdate(id:$id,urlRedirect:$urlRedirect){urlRedirect{id path target}userErrors{field message}}}
```
