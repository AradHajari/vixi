# Discounts: recipes (2026-04)

Scope: `write_discounts`. Storefront-visible (approval unless `full_auto`).
Families: CODE (`discountCode*Create`) & AUTOMATIC (`discountAutomatic*Create`) x `Basic|Bxgy|FreeShipping`.
- `customerGets.value`: `percentage` (FRACTION: `0.2`=20%), `discountAmount{amount,appliesOnEachItem}`, or `discountOnQuantity{quantity,effect:{percentage}}`.
- `customerGets.items`: `{all:true}`, `{products:{productsToAdd,productVariantsToAdd}}`, or `{collections:{add}}`.
- `context` (replaces `customerSelection`): `{all:ALL}`, `{customerSegments:{add}}`, or `{customers:{add}}`.
- `combinesWith`: `{productDiscounts,orderDiscounts,shippingDiscounts}` (default none).
- `minimumRequirement`: `{subtotal:{greaterThanOrEqualToSubtotal:"100.00"}}` or `{quantity:{greaterThanOrEqualToQuantity:"3"}}`.
- Dates: ISO 8601 UTC (`endsAt:null` = open-ended; set `endsAt` for sales, state shop TZ). Codes unique/shop. Filters: `status:active|expired|scheduled`, `type:percentage|fixed_amount|bxgy|free_shipping`, `method:code|automatic`, `title:`, `code:`. Deactivate reverses via `*Activate`; verify `discountRedeemCodeBulkAdd` batch limit via Dev MCP.

```graphql
mutation CreateCodeDiscount($basicCodeDiscount:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$basicCodeDiscount){codeDiscountNode{id codeDiscount{... on DiscountCodeBasic{title status startsAt endsAt codes(first:3){nodes{code}}}}}userErrors{field message code}}}
# % on products: {"basicCodeDiscount":{"title":"Weekend 20%","code":"WEEKEND20","startsAt":"2026-10-24T00:00:00Z","endsAt":"2026-10-26T23:59:59Z","usageLimit":500,"appliesOncePerCustomer":true,"context":{"all":"ALL"},"combinesWith":{"productDiscounts":false,"orderDiscounts":false,"shippingDiscounts":true},"customerGets":{"value":{"percentage":0.2},"items":{"products":{"productsToAdd":["gid://shopify/Product/1"]}}}}}
# Fixed: minimumRequirement:{"subtotal":{"greaterThanOrEqualToSubtotal":"100.00"}}, customerGets:{"value":{"discountAmount":{"amount":"10.00","appliesOnEachItem":false}},"items":{"all":true}}
# Segment: context:{"customerSegments":{"add":["gid://shopify/Segment/1"]}}, appliesOncePerCustomer:true
mutation CreateAutomaticDiscount($automaticBasicDiscount:DiscountAutomaticBasicInput!){discountAutomaticBasicCreate(automaticBasicDiscount:$automaticBasicDiscount){automaticDiscountNode{id automaticDiscount{... on DiscountAutomaticBasic{title status startsAt endsAt}}}userErrors{field message code}}}
mutation CreateBxgy($bxgyCodeDiscount:DiscountCodeBxgyInput!){discountCodeBxgyCreate(bxgyCodeDiscount:$bxgyCodeDiscount){codeDiscountNode{id}userErrors{field message code}}}
# bxgy: {"customerBuys":{"value":{"quantity":"2"},"items":{"collections":{"add":["gid://shopify/Collection/1"]}}},"customerGets":{"value":{"discountOnQuantity":{"quantity":"1","effect":{"percentage":1.0}}},"items":{"collections":{"add":["gid://shopify/Collection/1"]}}},"usesPerOrderLimit":1}
mutation CreateFreeShipping($freeShippingCodeDiscount:DiscountCodeFreeShippingInput!){discountCodeFreeShippingCreate(freeShippingCodeDiscount:$freeShippingCodeDiscount){codeDiscountNode{id}userErrors{field message code}}}
query ListDiscounts($q:String){discountNodes(first:50,query:$q,sortKey:CREATED_AT,reverse:true){nodes{id discount{__typename ... on DiscountCodeBasic{title status startsAt endsAt asyncUsageCount codes(first:2){nodes{code}}}... on DiscountAutomaticBasic{title status startsAt endsAt}... on DiscountCodeBxgy{title status startsAt endsAt}... on DiscountCodeFreeShipping{title status startsAt endsAt}}}}}
mutation EndCodeDiscount($id:ID!){discountCodeDeactivate(id:$id){codeDiscountNode{id codeDiscount{... on DiscountCodeBasic{status endsAt}}}userErrors{field message}}}
mutation EndAutomaticDiscount($id:ID!){discountAutomaticDeactivate(id:$id){automaticDiscountNode{id automaticDiscount{... on DiscountAutomaticBasic{status endsAt}}}userErrors{field message}}}
mutation AddRedeemCodes($discountId:ID!,$codes:[DiscountRedeemCodeInput!]!){discountRedeemCodeBulkAdd(discountId:$discountId,codes:$codes){bulkCreation{id done codesCount}userErrors{field message}}}
mutation DeleteCodeDiscount($id:ID!){discountCodeDelete(id:$id){deletedCodeDiscountId userErrors{field message}}}
```
