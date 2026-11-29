# Fulfillment & shipping: recipes

An `Order` has `FulfillmentOrder`s (1/location). Fulfil `FulfillmentOrder` IDs (never order IDs) -> `Fulfillment`. Needs non-core `write_merchant_managed_fulfillment_orders` (`shop_context`); 3PL/app orders (`write_third_party_fulfillment_orders`/`write_assigned_fulfillment_orders`) belong to that app. Confirm before `notifyCustomer:true`. Holds: `shopify/orders/references/refunds-returns.md`.
- `query`: `status:open|in_progress|on_hold|scheduled|closed`, `assigned_location_id:`, `created_at:`.
- `fulfillmentCreate`: 1 call covers multiple fulfillment orders of 1 order; omit `fulfillmentOrderLineItems` to ship all remaining.
- `deliveryProfileUpdate`: deeply nested input — introspect `DeliveryProfileInput` via Dev MCP, read first, preview zones/rates before writing.

```graphql
query OpenFulfillmentOrders($after:String){fulfillmentOrders(first:50,after:$after,query:"status:open",sortKey:ID){pageInfo{hasNextPage endCursor}nodes{id status requestStatus fulfillAt order{id name createdAt}assignedLocation{name}supportedActions{action}lineItems(first:20){nodes{id remainingQuantity totalQuantity sku lineItem{title}}}}}}
mutation FulfillOrder($fulfillment:FulfillmentInput!){fulfillmentCreate(fulfillment:$fulfillment){fulfillment{id status trackingInfo{number url company}}userErrors{field message}}}
# fulfill: {"fulfillment":{"notifyCustomer":true,"trackingInfo":{"company":"DHL","number":"JD0146000012345","url":"https://www.dhl.com/track?id=JD0146000012345"},"lineItemsByFulfillmentOrder":[{"fulfillmentOrderId":"gid://shopify/FulfillmentOrder/1"}]}}
mutation UpdateTracking($fulfillmentId:ID!,$trackingInfoInput:FulfillmentTrackingInput!,$notifyCustomer:Boolean){fulfillmentTrackingInfoUpdate(fulfillmentId:$fulfillmentId,trackingInfoInput:$trackingInfoInput,notifyCustomer:$notifyCustomer){fulfillment{id trackingInfo{number url company}}userErrors{field message}}}
mutation CancelFulfillment($id:ID!){fulfillmentCancel(id:$id){fulfillment{id status}userErrors{field message}}}
mutation MoveFulfillmentOrder($id:ID!,$newLocationId:ID!){fulfillmentOrderMove(id:$id,newLocationId:$newLocationId){movedFulfillmentOrder{id status assignedLocation{name}}userErrors{field message}}}
query ShippingSetup{deliveryProfiles(first:10){nodes{id name default profileLocationGroups{locationGroup{id locations(first:5){nodes{name}}}locationGroupZones(first:20){nodes{zone{name countries{name}}methodDefinitions(first:10){nodes{name active rateProvider{... on DeliveryRateDefinition{price{amount currencyCode}}}}}}}}}}carrierServices(first:10){nodes{id name active}}}
```
