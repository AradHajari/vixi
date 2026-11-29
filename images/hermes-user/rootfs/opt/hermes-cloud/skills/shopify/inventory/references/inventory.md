# Inventory: recipes

Model: `InventoryItem` (1/variant) -> `InventoryLevel` per `Location` with named quantities (`available`, `on_hand`, `committed`, `reserved`, `incoming`, `damaged`, `quality_control`, `safety_stock`; normally edit `available`). Scopes: `write_inventory`, `read_locations` (transfers need non-core `write_inventory_transfers`; verify shipment flow via Dev MCP). Needs `tracked:true`; `inventoryPolicy:CONTINUE` oversells.
Always pass `changeFromQuantity` (prevents concurrent-sale overwrites). Shopify `reason`: `correction|cycle_count_available|damaged|received|restock|shrinkage|quality_control|other`.

```graphql
query Locations{locations(first:20){nodes{id name isActive fulfillsOnlineOrders address{city countryCode}}}}
query LowStockVariants($q:String,$after:String){productVariants(first:100,after:$after,query:$q,sortKey:INVENTORY_QUANTITY){pageInfo{hasNextPage endCursor}nodes{id displayName sku inventoryQuantity inventoryPolicy product{id title status}inventoryItem{id tracked inventoryLevels(first:5){nodes{location{id name}quantities(names:["available","on_hand","committed","incoming"]){name quantity}}}}}}}
# q: "inventory_quantity:<=5 product_status:active"
query OutOfStockPublished($after:String){products(first:100,after:$after,query:"inventory_total:0 status:active"){pageInfo{hasNextPage endCursor}nodes{id title status totalInventory tracksInventory onlineStoreUrl}}}
query ListTransfers{inventoryTransfers(first:20,sortKey:CREATED_AT,reverse:true){nodes{id name status dateCreated totalQuantity origin{name}destination{name}}}}
mutation AdjustStock($input:InventoryAdjustQuantitiesInput!){inventoryAdjustQuantities(input:$input){inventoryAdjustmentGroup{id reason changes{name delta quantityAfterChange item{id sku}location{name}}}userErrors{field message code}}}
# adj: {"input":{"name":"available","reason":"correction","referenceDocumentUri":"gid://vixi/Chat/count-1","changes":[{"inventoryItemId":"gid://shopify/InventoryItem/1","locationId":"gid://shopify/Location/1","delta":-2,"changeFromQuantity":7}]}}
mutation SetStock($input:InventorySetQuantitiesInput!){inventorySetQuantities(input:$input){inventoryAdjustmentGroup{id changes{name delta quantityAfterChange item{id sku}}}userErrors{field message code}}}
# set: {"input":{"name":"available","reason":"cycle_count_available","quantities":[{"inventoryItemId":"gid://shopify/InventoryItem/1","locationId":"gid://shopify/Location/1","quantity":12,"changeFromQuantity":7}]}}
mutation UpdateInventoryItem($id:ID!,$input:InventoryItemInput!){inventoryItemUpdate(id:$id,input:$input){inventoryItem{id sku tracked unitCost{amount currencyCode}}userErrors{field message}}}
mutation MoveStock($input:InventoryMoveQuantitiesInput!){inventoryMoveQuantities(input:$input){inventoryAdjustmentGroup{id changes{name delta item{sku}}}userErrors{field message code}}}
# move: {"input":{"reason":"damaged","referenceDocumentUri":"gid://vixi/Chat/dmg-1","changes":[{"inventoryItemId":"gid://shopify/InventoryItem/1","quantity":2,"from":{"locationId":"gid://shopify/Location/1","name":"available"},"to":{"locationId":"gid://shopify/Location/1","name":"damaged","ledgerDocumentUri":"gid://vixi/Chat/dmg-1"}}]}}
```
