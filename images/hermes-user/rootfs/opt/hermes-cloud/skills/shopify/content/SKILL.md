---
name: content
description: "Pages, blog posts, menus, files, metaobjects, theme basics: edit the store's content and navigation."
version: 1.1.2
triggers: ["write a blog post", "edit about page", "navigation menu", "upload file", metaobject, "theme settings", "add a page to my store", "edit the homepage", "faq page", "store menu"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, marketing-content, markets-i18n-seo, automation-apps]
---

# Content, navigation, files, themes

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_content`, `write_online_store_pages`, `write_online_store_navigation`, `write_files`, `write_metaobjects`, `write_themes`.

- **Pages/articles**: create UNPUBLISHED (`isPublished: false`), HTML body, review before publish. Edit changed fields via `pageUpdate`/`articleUpdate`. Articles need `author.name`. Handle collisions error (never rename silently); check placeholders/claims before publish. Legal pages: merchant facts only; advise legal review.
- **Menus**: `menuUpdate` REPLACES full tree — read `menus`, keep all existing items + `id`, add new ones, send complete list.
- **Files**: `fileCreate` (public HTTPS URL, set `alt`, poll `READY`), `fileUpdate`. Check usage before `fileDelete` (non-restorable).
- **Metaobjects**: `metaobjectDefinitionCreate` -> `metaobjectCreate` (storefront display needs a theme section).
- **Themes**: never edit `MAIN` directly — `themeDuplicate` -> `themeFilesUpsert` on copy -> review -> `themePublish` on merchant's word. Theme writes cannot `version_restore` (duplicate = backup). Validate Liquid (`validate_theme_codeblocks`). Large code: `shopify/store-ops` Coding work.

Refs: `references/pages-blogs-menus.md` · `references/files-metaobjects-themes.md`.
