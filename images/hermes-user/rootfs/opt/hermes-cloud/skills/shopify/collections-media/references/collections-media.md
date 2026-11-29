# Collections, media, metafields & publications

- **Collections**: manual (`collectionAddProductsV2`/`collectionRemoveProducts`, async job) vs smart (`ruleSet`; manual add fails). Columns: `TAG|TITLE|TYPE|VENDOR|VARIANT_PRICE|VARIANT_COMPARE_AT_PRICE|VARIANT_INVENTORY|IS_PRICE_REDUCED|PRODUCT_METAFIELD_DEFINITION`. Relations: `EQUALS|NOT_EQUALS|CONTAINS|GREATER_THAN|LESS_THAN|STARTS_WITH|ENDS_WITH`.
- **Media**: `originalSource`=public HTTPS URL; async -> poll `status:READY`; set `alt`.
- **Metafields**: `metafieldsSet` (<=25/call, upsert; `type` required without definition; `compareDigest` guards concurrency).
- **Publications**: visible iff published AND `status:ACTIVE`.

```graphql
query ListCollections($after:String){collectionsCount{count}collections(first:100,after:$after,sortKey:UPDATED_AT,reverse:true){pageInfo{hasNextPage endCursor}nodes{id title handle productsCount{count}ruleSet{appliedDisjunctively rules{column relation condition}}}}}
mutation CreateSmartCollection($input:CollectionInput!){collectionCreate(input:$input){collection{id title handle ruleSet{rules{column relation condition}}}userErrors{field message}}}
# smart: {"input":{"title":"Sale","descriptionHtml":"<p>Sale.</p>","ruleSet":{"appliedDisjunctively":false,"rules":[{"column":"TAG","relation":"EQUALS","condition":"sale-weekend"}]}}}
mutation AddToCollection($id:ID!,$productIds:[ID!]!){collectionAddProductsV2(id:$id,productIds:$productIds){job{id done}userErrors{field message}}}
mutation RemoveFromCollection($id:ID!,$productIds:[ID!]!){collectionRemoveProducts(id:$id,productIds:$productIds){job{id done}userErrors{field message}}}
mutation UpdateCollection($input:CollectionInput!){collectionUpdate(input:$input){collection{id title descriptionHtml seo{title description}}userErrors{field message}}}
mutation AddProductImage($productId:ID!,$media:[CreateMediaInput!]!){productCreateMedia(productId:$productId,media:$media){media{id alt mediaContentType status}mediaUserErrors{field message code}userErrors{field message}}}
# media: {"productId":"gid://shopify/Product/1","media":[{"originalSource":"https://example.com/a.jpg","alt":"Linen shirt","mediaContentType":"IMAGE"}]}
mutation SetImageAlt($productId:ID!,$media:[UpdateMediaInput!]!){productUpdateMedia(productId:$productId,media:$media){media{id alt}mediaUserErrors{field message}userErrors{field message}}}
query ProductsMissingMedia($after:String){products(first:100,after:$after,query:"media_count:0"){pageInfo{hasNextPage endCursor}nodes{id title status mediaCount{count}}}}
mutation SetMetafields($metafields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$metafields){metafields{id namespace key type value}userErrors{field message code}}}
# mf: {"metafields":[{"ownerId":"gid://shopify/Product/1","namespace":"custom","key":"care","type":"multi_line_text_field","value":"Wash cold."}]}
query MetafieldDefinitionsForProducts{metafieldDefinitions(ownerType:PRODUCT,first:50){nodes{id namespace key name type{name}pinnedPosition}}}
query ListPublications{publications(first:20){nodes{id name catalog{id title}}}}
mutation PublishProduct($id:ID!,$input:[PublicationInput!]!){publishablePublish(id:$id,input:$input){publishable{... on Product{id title resourcePublicationsCount{count}}}userErrors{field message}}}
mutation UnpublishProduct($id:ID!,$input:[PublicationInput!]!){publishableUnpublish(id:$id,input:$input){publishable{... on Product{id title}}userErrors{field message}}}
# pub: {"id":"gid://shopify/Product/1","input":[{"publicationId":"gid://shopify/Publication/1"}]}
```
