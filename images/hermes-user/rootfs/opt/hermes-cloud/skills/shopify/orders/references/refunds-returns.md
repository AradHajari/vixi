# Refunds, returns, holds & problem orders (money = HIGH)

Preview via `suggestedRefund` (exact amount, items, restock, email choice) -> call `refundCreate` once. Never exceed `suggestedRefund` unless merchant specifies (`allowOverRefunding` off). Refunds cannot restore.
- `refundCreate`: copy `transactions` from `suggestedTransactions` (`parentId`, `gateway`, `kind:REFUND`, `amount`). `restockType`: `RETURN` (needs `locationId`), `CANCEL` (unfulfilled), `NO_RESTOCK`. `notify:true` emails customer.
- Returns: `returnableFulfillments` -> `returnCreate` (or `returnRequest` -> `returnApproveRequest`/`returnDeclineRequest`) -> `returnProcess`/`returnRefund` (HIGH) -> `returnClose`. Reasons: `COLOR|DEFECTIVE|NOT_AS_DESCRIBED|OTHER|SIZE_TOO_LARGE|SIZE_TOO_SMALL|STYLE|UNWANTED|WRONG_ITEM`.
- Holds (normal, reversible) reasons: `AWAITING_PAYMENT|HIGH_RISK_OF_FRAUD|INCORRECT_ADDRESS|INVENTORY_OUT_OF_STOCK|OTHER|AWAITING_RETURN_ITEMS`.

```graphql
query SuggestRefund($id:ID!,$refundLineItems:[RefundLineItemInput!],$refundShipping:Boolean){order(id:$id){id name suggestedRefund(refundLineItems:$refundLineItems,refundShipping:$refundShipping){amountSet{shopMoney{amount currencyCode}}subtotalSet{shopMoney{amount}}totalTaxSet{shopMoney{amount}}suggestedTransactions{gateway kind parentTransaction{id}amountSet{shopMoney{amount}}}refundLineItems{quantity lineItem{id title}restockType}}}}
mutation RefundOrder($input:RefundInput!){refundCreate(input:$input){refund{id totalRefundedSet{shopMoney{amount currencyCode}}}order{id displayFinancialStatus}userErrors{field message}}}
# refund: {"input":{"orderId":"gid://shopify/Order/1","note":"Damaged.","notify":true,"refundLineItems":[{"lineItemId":"gid://shopify/LineItem/1","quantity":1,"restockType":"RETURN","locationId":"gid://shopify/Location/1"}],"transactions":[{"orderId":"gid://shopify/Order/1","parentId":"gid://shopify/OrderTransaction/1","gateway":"bogus","kind":"REFUND","amount":"49.00"}]}}
query Returnable($orderId:ID!){returnableFulfillments(orderId:$orderId,first:10){nodes{id fulfillment{id}returnableFulfillmentLineItems(first:20){nodes{quantity fulfillmentLineItem{id lineItem{id title}}}}}}}
mutation CreateReturn($returnInput:ReturnInput!){returnCreate(returnInput:$returnInput){return{id status name returnLineItems(first:10){nodes{id quantity}}}userErrors{field message}}}
# return: {"returnInput":{"orderId":"gid://shopify/Order/1","notifyCustomer":false,"returnLineItems":[{"fulfillmentLineItemId":"gid://shopify/FulfillmentLineItem/1","quantity":1,"returnReason":"SIZE_TOO_SMALL","returnReasonNote":"Larger size"}]}}
mutation CloseReturn($id:ID!){returnClose(id:$id){return{id status}userErrors{field message}}}
mutation HoldFulfillment($id:ID!,$fulfillmentHold:FulfillmentOrderHoldInput!){fulfillmentOrderHold(id:$id,fulfillmentHold:$fulfillmentHold){fulfillmentOrder{id status fulfillmentHolds{id reason reasonNotes}}userErrors{field message}}}
mutation ReleaseHold($id:ID!){fulfillmentOrderReleaseHold(id:$id){fulfillmentOrder{id status}userErrors{field message}}}
query ProblemOrders($q:String){orders(first:50,query:$q,sortKey:CREATED_AT,reverse:true){nodes{id name createdAt displayFinancialStatus displayFulfillmentStatus risk{recommendation}fulfillmentOrders(first:3){nodes{id status fulfillmentHolds{reason}}}}}}
# q: "financial_status:pending OR risk_level:high OR fulfillment_status:unfulfilled"
```
