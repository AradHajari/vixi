---
name: inventory
description: "Stock counts, adjustments, locations, low-stock checks, reorder: read and change inventory levels safely."
version: 1.1.2
triggers: ["stock level", "out of stock", "adjust inventory", "low stock", "inventory by location", reorder, "how many do i have left", "how many are left in stock", restock, "what is running low", "units left"]
tools: [shopify_store_overview, shopify_graphql_query, shopify_graphql_mutation, version_restore]
related: [store-ops, catalog, fulfillment, playbooks]
---

# Inventory

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_inventory`, `read_locations` (`write_locations` to manage locations).

- **Read**: `productVariants(query: "inventory_quantity:<=5")`, or `inventoryItem.inventoryLevels` per location (`shopify_store_overview` lists first 10 <=5). Stock is per location — ask which when >1 active; `tracked: false` has no real stock.
- **Delta** (received/damaged): `inventoryAdjustQuantities` (`delta` + `changeFromQuantity`).
- **Absolute count**: `inventorySetQuantities` (`quantity` + `changeFromQuantity`). Always pass `changeFromQuantity` to prevent concurrent-sale overwrites.
- **States/locations**: `inventoryMoveQuantities` (`available` -> `damaged`). Location transfers need non-core `write_inventory_transfers`; check input first.
- **Fields**: quantity `name` is usually `available` (`on_hand` includes committed); pass Shopify `reason` + traceable `referenceDocumentUri`.
- **Tracking/cost/policy**: `inventoryItemUpdate`. `inventoryPolicy: CONTINUE` allows overselling (storefront-visible). Never fudge stock for reports; `version_restore` may conflict after new sales. Reorder: `shopify/playbooks` (`low-stock.md`).

Ref: `references/inventory.md`.
