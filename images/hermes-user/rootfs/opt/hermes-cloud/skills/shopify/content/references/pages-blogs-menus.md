# Pages, blogs, articles & navigation menus

Scopes: `write_content`, `write_online_store_pages`, `write_online_store_navigation`. Body=HTML; create `isPublished:false` for review. Never invent policies, shipping times, prices, guarantees, or legal text (advise legal review).
- Articles need `blogId` + `author.name`; use `tags`, `summary` (HTML).
- Menus: `menuUpdate` REPLACES full tree (read first, keep all existing items + `id`, add new ones, send complete list). `main-menu`/`footer` cannot be deleted. Item `type`: `FRONTPAGE|COLLECTION|COLLECTIONS|PRODUCT|CATALOG|PAGE|BLOG|ARTICLE|SEARCH|SHOP_POLICY|HTTP` (`url`)|`METAOBJECT|CUSTOMER_ACCOUNT_PAGE` (linked types need `resourceId`).

```graphql
query ListPages($q:String){pagesCount{count}pages(first:50,query:$q,sortKey:UPDATED_AT,reverse:true){nodes{id title handle isPublished updatedAt templateSuffix}}}
mutation CreatePage($page:PageCreateInput!){pageCreate(page:$page){page{id title handle isPublished}userErrors{field message code}}}
# page: {"page":{"title":"FAQ","handle":"faq","isPublished":false,"body":"<h2>Shipping</h2><p>1-2 business days.</p>"}}
mutation UpdatePage($id:ID!,$page:PageUpdateInput!){pageUpdate(id:$id,page:$page){page{id title isPublished updatedAt}userErrors{field message code}}}
query ListBlogs{blogs(first:10){nodes{id title handle commentPolicy}}articles(first:20,sortKey:PUBLISHED_AT,reverse:true){nodes{id title handle isPublished publishedAt blog{id title}tags}}}
mutation CreateArticle($article:ArticleCreateInput!){articleCreate(article:$article){article{id title handle isPublished blog{title}}userErrors{field message code}}}
# article: {"article":{"blogId":"gid://shopify/Blog/1","title":"Linen care","author":{"name":"Acme"},"isPublished":false,"tags":["care"],"summary":"<p>3 rules.</p>","body":"<p>Wash cold.</p>"}}
mutation UpdateArticle($id:ID!,$article:ArticleUpdateInput!){articleUpdate(id:$id,article:$article){article{id title isPublished updatedAt}userErrors{field message code}}}
query ReadMenus{menus(first:10){nodes{id title handle items{id title type url resourceId items{id title type url resourceId}}}}}
mutation UpdateMenu($id:ID!,$title:String!,$items:[MenuItemUpdateInput!]!){menuUpdate(id:$id,title:$title,items:$items){menu{id title items{id title type url}}userErrors{field message code}}}
# menu: {"id":"gid://shopify/Menu/1","title":"Footer","items":[{"id":"gid://shopify/MenuItem/1","title":"Contact","type":"HTTP","url":"/pages/contact"},{"title":"FAQ","type":"PAGE","url":"/pages/faq","resourceId":"gid://shopify/Page/1"}]}
```
