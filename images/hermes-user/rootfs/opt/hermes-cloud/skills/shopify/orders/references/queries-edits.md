# Orders: read, edit, cancel, capture & drafts

Scopes: `read_orders` (60d) / `read_all_orders` (>60d, Shopify approval). Customer PII needs Protected customer data. Amounts = `shopMoney` (presentment currency may differ).
`query`: `financial_status:paid|pending|refunded|partially_refunded|voided|authorized`, `fulfillment_status:unfulfilled|partial|fulfilled`, `status:open|closed|cancelled`, `created_at:>=2026-10-01`, `tag:`, `name:#1042`, `email:`, `risk_level:high`, `sku:`, `channel:web`. Sort: `CREATED_AT|PROCESSED_AT|TOTAL_PRICE|UPDATED_AT|ORDER_NUMBER`.
- `orderUpdate`: replaces `tags` wholesale (use `tagsAdd`/`tagsRemove`).
- `orderCancel` (HIGH, async `job{id done}` -> check `cancelledAt`, irreversible): `reason`=`CUSTOMER|DECLINED|FRAUD|INVENTORY|STAFF|OTHER`, `restock` required, `refund:true` refunds original method.
- `orderCapture` (HIGH, `authorized` only; `parentTransactionId`=auth txn); `orderMarkAsPaid` (HIGH, offline only).
- Edits: `orderEditBegin` -> edit ops (pass `calculatedOrder` ID) -> `orderEditCommit` (HIGH; lowering paid total still needs `refundCreate`).
- Drafts: `draftOrderCreate` -> `draftOrderInvoiceSend` -> `draftOrderComplete` (`paymentPending:true` = invoice later).

```graphql
query ListOrders($q:String,$after:String){ordersCount(query:$q,limit:10000){count precision}orders(first:50,after:$after,query:$q,sortKey:CREATED_AT,reverse:true){pageInfo{hasNextPage endCursor}nodes{id name createdAt displayFinancialStatus displayFulfillmentStatus tags currentTotalPriceSet{shopMoney{amount currencyCode}}customer{id displayName}lineItems(first:5){nodes{id title quantity sku}}}}}
query OrderDetail($id:ID!){order(id:$id){id name createdAt cancelledAt closedAt note tags email displayFinancialStatus displayFulfillmentStatus totalPriceSet{shopMoney{amount currencyCode}}totalRefundedSet{shopMoney{amount currencyCode}}totalOutstandingSet{shopMoney{amount currencyCode}}lineItems(first:50){nodes{id title quantity refundableQuantity sku originalUnitPriceSet{shopMoney{amount}}variant{id}}}transactions(first:20){id kind status gateway amountSet{shopMoney{amount currencyCode}}parentTransaction{id}}refunds{id createdAt note totalRefundedSet{shopMoney{amount}}}fulfillmentOrders(first:10){nodes{id status supportedActions{action}assignedLocation{name}}}returns(first:5){nodes{id status name}}shippingAddress{city provinceCode countryCodeV2}}}
mutation UpdateOrderNote($input:OrderInput!){orderUpdate(input:$input){order{id name note tags}userErrors{field message}}}
mutation CloseOrder($input:OrderCloseInput!){orderClose(input:$input){order{id closedAt}userErrors{field message}}}
mutation CancelOrder($orderId:ID!,$reason:OrderCancelReason!,$refund:Boolean,$restock:Boolean!,$notifyCustomer:Boolean,$staffNote:String){orderCancel(orderId:$orderId,reason:$reason,refund:$refund,restock:$restock,notifyCustomer:$notifyCustomer,staffNote:$staffNote){job{id done}orderCancelUserErrors{field message code}userErrors{field message}}}
mutation CapturePayment($input:OrderCaptureInput!){orderCapture(input:$input){transaction{id kind status amountSet{shopMoney{amount currencyCode}}}userErrors{field message}}}
# capture: {"input":{"id":"gid://shopify/Order/1","parentTransactionId":"gid://shopify/OrderTransaction/1","amount":"49.00"}}
mutation MarkPaid($input:OrderMarkAsPaidInput!){orderMarkAsPaid(input:$input){order{id displayFinancialStatus}userErrors{field message}}}
mutation EditBegin($id:ID!){orderEditBegin(id:$id){calculatedOrder{id lineItems(first:50){nodes{id title quantity}}}userErrors{field message}}}
mutation EditSetQuantity($id:ID!,$lineItemId:ID!,$quantity:Int!,$restock:Boolean){orderEditSetQuantity(id:$id,lineItemId:$lineItemId,quantity:$quantity,restock:$restock){calculatedOrder{id totalOutstandingSet{shopMoney{amount currencyCode}}}userErrors{field message}}}
mutation EditAddVariant($id:ID!,$variantId:ID!,$quantity:Int!){orderEditAddVariant(id:$id,variantId:$variantId,quantity:$quantity){calculatedOrder{id}calculatedLineItem{id title quantity}userErrors{field message}}}
mutation EditCommit($id:ID!,$notifyCustomer:Boolean,$staffNote:String){orderEditCommit(id:$id,notifyCustomer:$notifyCustomer,staffNote:$staffNote){order{id name totalPriceSet{shopMoney{amount currencyCode}}}userErrors{field message}}}
mutation CreateDraft($input:DraftOrderInput!){draftOrderCreate(input:$input){draftOrder{id name status totalPriceSet{shopMoney{amount currencyCode}}invoiceUrl}userErrors{field message}}}
# draft: {"input":{"email":"buyer@example.com","note":"Phone","lineItems":[{"variantId":"gid://shopify/ProductVariant/11","quantity":2}],"appliedDiscount":{"valueType":"PERCENTAGE","value":10,"title":"Loyalty 10%"}}}
mutation CompleteDraft($id:ID!,$paymentPending:Boolean){draftOrderComplete(id:$id,paymentPending:$paymentPending){draftOrder{id status order{id name}}userErrors{field message}}}
```
