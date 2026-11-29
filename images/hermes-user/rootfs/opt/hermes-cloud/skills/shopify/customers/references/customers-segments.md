# Customers: recipes

Scopes: `read_customers`/`write_customers`. PII needs Protected customer data (Partner Dashboard); say plainly on nulls/denials; never copy PII into notes/tags/discounts/logs.
`query`: `email:`, `tag:`, `orders_count:>=3`, `total_spent:>500`, `country:US`, `state:ENABLED`, `accepts_marketing:true`, `last_order_date:<2026-07-01`. No spend sort key -> filter + rank locally (or `shopify_bulk_query`).
- `customerUpdate`: replaces `tags` wholesale (use `tagsAdd`/`tagsRemove`); email/phone unique/shop; never set `emailMarketingConsent` here.
- Consent: verified consent/unsubscribes only (`SUBSCRIBED|UNSUBSCRIBED|NOT_SUBSCRIBED|PENDING`); never re-subscribe unsubscribed or purchased lists.
- Merge (HIGH, irreversible): non-core `write_customer_merge`; `customerOneId` kept; run `customerMergePreview` first.
- Delete (HIGH): `customerDelete` needs 0 orders; GDPR erasure (`customerRequestDataErasure`) is legal — never run unprompted.

```graphql
query FindCustomers($q:String,$after:String){customersCount(query:$q,limit:10000){count precision}customers(first:50,after:$after,query:$q,sortKey:UPDATED_AT,reverse:true){pageInfo{hasNextPage endCursor}nodes{id displayName tags numberOfOrders createdAt amountSpent{amount currencyCode}lastOrder{id name createdAt}defaultEmailAddress{emailAddress marketingState}}}}
query TopCustomers($q:String){customers(first:250,query:$q){nodes{id displayName numberOfOrders amountSpent{amount currencyCode}lastOrder{createdAt}}}}
query CustomerDetail($id:ID!){customer(id:$id){id displayName note tags state createdAt numberOfOrders amountSpent{amount currencyCode}defaultEmailAddress{emailAddress marketingState marketingOptInLevel}defaultPhoneNumber{phoneNumber marketingState}defaultAddress{city provinceCode countryCodeV2}orders(first:10,sortKey:CREATED_AT,reverse:true){nodes{id name createdAt displayFinancialStatus totalPriceSet{shopMoney{amount currencyCode}}}}metafields(first:10){nodes{namespace key value}}}}
mutation UpdateCustomer($input:CustomerInput!){customerUpdate(input:$input){customer{id displayName note tags}userErrors{field message}}}
mutation TagCustomer($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){node{id}userErrors{field message}}}
mutation SetEmailConsent($input:CustomerEmailMarketingConsentUpdateInput!){customerEmailMarketingConsentUpdate(input:$input){customer{id defaultEmailAddress{marketingState marketingOptInLevel}}userErrors{field message}}}
# consent: {"input":{"customerId":"gid://shopify/Customer/1","emailMarketingConsent":{"marketingState":"UNSUBSCRIBED","marketingOptInLevel":"SINGLE_OPT_IN"}}}
query MergePreview($one:ID!,$two:ID!){customerMergePreview(customerOneId:$one,customerTwoId:$two){resultingCustomerId customerMergeErrors{errorFields message}defaultFields{firstName lastName tags note}}}
mutation MergeCustomers($one:ID!,$two:ID!){customerMerge(customerOneId:$one,customerTwoId:$two){resultingCustomerId job{id done}userErrors{field message}}}
mutation DeleteCustomer($input:CustomerDeleteInput!){customerDelete(input:$input){deletedCustomerId userErrors{field message}}}
```
