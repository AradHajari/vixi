# Marketing activities & segments

- **Shopify Email**: no Admin API mutation to send/schedule/read drafts. Build segment + draft copy (subjects, preview, body, CTA, code from `shopify/marketing/references/discounts.md`); merchant pastes into Marketing > Campaigns.
- **Consent**: `customerEmailMarketingConsentUpdate` records verified consent only (`shopify/customers`); sends nothing.
- **External campaigns**: `marketingActivityCreateExternal` attributes off-platform campaigns in Shopify Marketing reports; does not run/pay for ads (offer copy, segments, UTM links, tracked activities). Abandoned-checkout emails & Flow live in Shopify admin.
- **Segment syntax** (distinct from ShopifyQL & customer search): `number_of_orders >= 2`, `amount_spent > 200`, `customer_tags CONTAINS 'vip'`, `email_subscription_status = 'SUBSCRIBED'`, `last_order_date < -90d`, `customer_countries CONTAINS 'US'` with `AND`/`OR`. Check valid filters via `segmentFilters`; preview via `customerSegmentMembers`.

```graphql
query SegmentFilterList{segmentFilters(first:100){nodes{queryName localizedName multiValue}}}
query ListSegments{segmentsCount{count}segments(first:50,sortKey:CREATION_DATE,reverse:true){nodes{id name query creationDate}}}
mutation CreateSegment($name:String!,$query:String!){segmentCreate(name:$name,query:$query){segment{id name query}userErrors{field message}}}
# seg: {"name":"Lapsed 90d, 2+","query":"number_of_orders >= 2 AND last_order_date < -90d AND email_subscription_status = 'SUBSCRIBED'"}
query SegmentPreview($segmentId:ID!){customerSegmentMembers(segmentId:$segmentId,first:10){totalCount edges{node{id displayName numberOfOrders amountSpent{amount currencyCode}}}}}
mutation TrackCampaign($input:MarketingActivityCreateExternalInput!){marketingActivityCreateExternal(input:$input){marketingActivity{id title status tactic marketingChannelType}userErrors{field message}}}
# track: {"input":{"title":"Autumn NL","remoteId":"autumn-2026-nl","remoteUrl":"https://example.com/nl","tactic":"NEWSLETTER","marketingChannelType":"EMAIL","status":"ACTIVE","utm":{"campaign":"autumn-2026","source":"newsletter","medium":"email"},"start":"2026-10-24T09:00:00Z"}}
query ListMarketingActivities{marketingActivities(first:25,sortKey:CREATED_AT,reverse:true){nodes{id title status tactic marketingChannelType createdAt adSpend{amount currencyCode}utmParameters{campaign source medium}}}}
```
