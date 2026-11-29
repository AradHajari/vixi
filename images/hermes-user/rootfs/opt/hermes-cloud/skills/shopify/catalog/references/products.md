# Products: recipes (2026-04)

`query`: `status:active`, `tag:`, `vendor:`, `product_type:`, `title:*x*`, `inventory_total:<5`, `created_at:>2026-01-01`, `-tag:archived`. Sort: `TITLE|UPDATED_AT|CREATED_AT|INVENTORY_TOTAL|VENDOR|PRODUCT_TYPE|ID`.
- `productCreate`: `product:ProductCreateInput` (not `input:`), default `status:DRAFT`; makes 1 default variant (price/SKU via `productVariantsBulkUpdate`).
- `productUpdate`: changed fields only (`tags` replaces all -> `tagsAdd`/`tagsRemove`; handle edits -> `redirectNewHandle:true`). `productChangeStatus`: `ACTIVE|DRAFT|ARCHIVED`.
- `productSet`: full upsert (`synchronous:true`; omitted variants DELETED; `optionValues` match `productOptions`; `identifier:{id}`/`handle`/`customId` to update).
- `productDelete`: HIGH risk, non-restorable (prefer `ARCHIVED`).

```graphql
query FindProducts($q:String,$after:String){productsCount(query:$q,limit:10000){count precision}products(first:50,after:$after,query:$q,sortKey:UPDATED_AT,reverse:true){pageInfo{hasNextPage endCursor}nodes{id title handle status vendor productType tags totalInventory priceRangeV2{minVariantPrice{amount currencyCode}maxVariantPrice{amount currencyCode}}featuredMedia{id alt}}}}
query ProductDetail($id:ID!){product(id:$id){id title handle status descriptionHtml vendor productType tags onlineStoreUrl seo{title description}options{id name position optionValues{id name}}variants(first:100){nodes{id title sku barcode price compareAtPrice inventoryQuantity inventoryPolicy selectedOptions{name value}inventoryItem{id tracked unitCost{amount}}}}media(first:20){nodes{id alt mediaContentType preview{image{url}}}}collections(first:20){nodes{id title}}metafields(first:20){nodes{namespace key type value}}resourcePublicationsCount{count}}}
query CatalogFacets{productTypes(first:100){nodes}productVendors(first:100){nodes}productTags(first:250){nodes}}
mutation CreateDraftProduct($product:ProductCreateInput!){productCreate(product:$product){product{id title handle status variants(first:5){nodes{id title}}}userErrors{field message}}}
# create: {"product":{"title":"Linen Shirt","descriptionHtml":"<p>Linen.</p>","vendor":"Acme","productType":"Shirt","tags":["summer"],"status":"DRAFT"}}
mutation UpdateProduct($product:ProductUpdateInput!){productUpdate(product:$product){product{id title status descriptionHtml seo{title description}tags}userErrors{field message}}}
mutation AddTags($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){node{id}userErrors{field message}}}
mutation RemoveTags($id:ID!,$tags:[String!]!){tagsRemove(id:$id,tags:$tags){node{id}userErrors{field message}}}
mutation SetStatus($productId:ID!,$status:ProductStatus!){productChangeStatus(productId:$productId,status:$status){product{id status}userErrors{field message}}}
mutation UpsertProduct($input:ProductSetInput!){productSet(input:$input,synchronous:true){product{id title status variants(first:50){nodes{id title sku price}}}userErrors{field message code}}}
# set: {"input":{"title":"Linen Shirt","status":"DRAFT","productOptions":[{"name":"Size","position":1,"values":[{"name":"S"},{"name":"M"}]}],"variants":[{"optionValues":[{"optionName":"Size","name":"S"}],"price":"49.00","sku":"LS-S"}]}}
mutation DuplicateProduct($productId:ID!,$newTitle:String!){productDuplicate(productId:$productId,newTitle:$newTitle,newStatus:DRAFT,includeImages:true){newProduct{id title status}userErrors{field message}}}
mutation DeleteProduct($input:ProductDeleteInput!){productDelete(input:$input){deletedProductId userErrors{field message}}}
```
