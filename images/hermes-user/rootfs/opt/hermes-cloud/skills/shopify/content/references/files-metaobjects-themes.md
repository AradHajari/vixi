# Files, metaobjects & theme basics

- **Files**: `originalSource`=public HTTPS URL; async -> poll `fileStatus:READY`; set `alt`. Deleting breaks refs and cannot restore — check usage & confirm.
- **Metaobjects**: define once, then create entries (storefront display needs theme metafield/section wiring).
- **Themes**: needs `write_themes` (+ Theme API exemption for public apps; custom apps exempt). Never edit `MAIN` directly: `themeDuplicate` -> `themeFilesUpsert` on copy -> review -> `themePublish` on merchant's word. No `version_restore` for theme files (duplicate = backup). Validate Liquid via Dev MCP (`validate_theme_codeblocks`, `learn_shopify_api`, `search_docs_chunks`, `introspect_graphql_schema`, `validate_graphql_codeblocks`, `fetch_full_docs`). Large edits -> `shopify/store-ops` Coding work.

```graphql
query ListFiles($q:String,$after:String){files(first:50,after:$after,query:$q,sortKey:CREATED_AT,reverse:true){pageInfo{hasNextPage endCursor}nodes{id alt fileStatus createdAt ... on MediaImage{image{url width height}}... on GenericFile{url mimeType}}}}
mutation UploadFile($files:[FileCreateInput!]!){fileCreate(files:$files){files{id alt fileStatus}userErrors{field message code}}}
# file: {"files":[{"originalSource":"https://example.com/banner.jpg","contentType":"IMAGE","alt":"Autumn sale banner"}]}
mutation SetFileAlt($files:[FileUpdateInput!]!){fileUpdate(files:$files){files{id alt}userErrors{field message code}}}
query MetaobjectDefinitions{metaobjectDefinitions(first:25){nodes{id type name metaobjectsCount fieldDefinitions{key name type{name}required}}}}
mutation DefineMetaobject($definition:MetaobjectDefinitionCreateInput!){metaobjectDefinitionCreate(definition:$definition){metaobjectDefinition{id type name}userErrors{field message code}}}
# def: {"definition":{"type":"faq_entry","name":"FAQ entry","displayNameKey":"question","fieldDefinitions":[{"key":"question","name":"Question","type":"single_line_text_field","required":true},{"key":"answer","name":"Answer","type":"multi_line_text_field"}]}}
mutation CreateMetaobject($metaobject:MetaobjectCreateInput!){metaobjectCreate(metaobject:$metaobject){metaobject{id handle displayName fields{key value}}userErrors{field message code}}}
# entry: {"metaobject":{"type":"faq_entry","fields":[{"key":"question","value":"Shipping?"},{"key":"answer","value":"1-2 business days."}]}}
query ListMetaobjects($type:String!){metaobjects(type:$type,first:50){nodes{id handle displayName updatedAt fields{key value}}}}
query ThemesList{themes(first:20){nodes{id name role processing updatedAt}}}
query ReadThemeFile($id:ID!,$filenames:[String!]!){theme(id:$id){id name role files(filenames:$filenames,first:5){nodes{filename size contentType body{... on OnlineStoreThemeFileBodyText{content}}}}}}
mutation DuplicateTheme($id:ID!,$name:String){themeDuplicate(id:$id,name:$name){newTheme{id name role}userErrors{field message}}}
mutation WriteThemeFile($themeId:ID!,$files:[OnlineStoreThemeFilesUpsertFileInput!]!){themeFilesUpsert(themeId:$themeId,files:$files){upsertedThemeFiles{filename}userErrors{field message}}}
# theme: {"themeId":"gid://shopify/OnlineStoreTheme/2","files":[{"filename":"snippets/announcement-note.liquid","body":{"type":"TEXT","value":"<p>Free shipping</p>"}}]}
```
