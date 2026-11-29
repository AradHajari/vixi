# Variants & options: recipes

Single-variant mutations (`productVariantCreate/Update/Delete`) removed in 2024-04; use bulk mutations. Every product has >=1 variant ("Default Title" if no options).
- `productVariantsBulkUpdate`: 1 product, <=250 variants/call. Prices = strings (`"49.00"`). Sale: `compareAtPrice`=original, `price`=sale (end: `compareAtPrice:null`). Keep `allowPartialUpdates` off for all-or-nothing.
- `productVariantsBulkCreate`: option values must exist; `strategy:REMOVE_STANDALONE_VARIANT` drops default variant. `productVariantsBulkDelete`: HIGH risk.
- `productOptionsCreate`: `variantStrategy:LEAVE_AS_IS` (assigns 1st value to existing) or `CREATE` (cross product).

```graphql
query ListVariants($q:String,$after:String){productVariants(first:100,after:$after,query:$q,sortKey:INVENTORY_QUANTITY){pageInfo{hasNextPage endCursor}nodes{id displayName sku barcode price compareAtPrice inventoryQuantity inventoryPolicy product{id title status}inventoryItem{id tracked unitCost{amount currencyCode}}}}}
mutation UpdateVariants($productId:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$productId,variants:$variants){product{id title}productVariants{id title sku barcode price compareAtPrice inventoryItem{id unitCost{amount}}}userErrors{field message code}}}
# update: {"productId":"gid://shopify/Product/1","variants":[{"id":"gid://shopify/ProductVariant/11","price":"39.20","compareAtPrice":"49.00","barcode":"0123456789012","inventoryItem":{"sku":"LS-S","cost":"12.50"}}]}
mutation AddVariants($productId:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkCreate(productId:$productId,variants:$variants,strategy:REMOVE_STANDALONE_VARIANT){productVariants{id title sku price}userErrors{field message code}}}
# add: {"productId":"gid://shopify/Product/1","variants":[{"optionValues":[{"optionName":"Size","name":"L"}],"price":"49.00","inventoryItem":{"sku":"LS-L","tracked":true}}]}
mutation DeleteVariants($productId:ID!,$variantsIds:[ID!]!){productVariantsBulkDelete(productId:$productId,variantsIds:$variantsIds){product{id variants(first:50){nodes{id title}}}userErrors{field message code}}}
mutation ReorderVariants($productId:ID!,$positions:[ProductVariantPositionInput!]!){productVariantsBulkReorder(productId:$productId,positions:$positions){product{id}userErrors{field message code}}}
mutation AddOption($productId:ID!,$options:[OptionCreateInput!]!){productOptionsCreate(productId:$productId,options:$options,variantStrategy:LEAVE_AS_IS){product{id options{id name optionValues{id name}}}userErrors{field message code}}}
# opt: {"productId":"gid://shopify/Product/1","options":[{"name":"Color","values":[{"name":"Blue"},{"name":"Sand"}]}]}
mutation RenameOptionValue($productId:ID!,$option:OptionUpdateInput!,$optionValuesToUpdate:[OptionValueUpdateInput!]){productOptionUpdate(productId:$productId,option:$option,optionValuesToUpdate:$optionValuesToUpdate){product{id options{id name optionValues{id name}}}userErrors{field message code}}}
```
