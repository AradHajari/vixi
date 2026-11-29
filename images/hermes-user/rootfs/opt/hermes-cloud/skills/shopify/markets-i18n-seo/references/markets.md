# Markets, catalogs, price lists & locales (2026-04)

Model: `Market`=regions/conditions + web presences + currency settings + catalogs (`Catalog` links market to `PriceList` + `Publication`). Scopes: `write_markets`, `write_locales`, `write_translations`. Preview before/after regions, currency, price adjustments. Taxes, duties, payments live in Shopify admin Settings.
Create markets as `DRAFT`. `parent.adjustment.type`: `PERCENTAGE_DECREASE|PERCENTAGE_INCREASE`; `value`=percent number. Fixed overrides: `priceListFixedPricesAdd`.

```graphql
query MarketsOverview{markets(first:25){nodes{id name handle status type conditions{regionsCondition{regions(first:20){nodes{name ... on MarketRegionCountry{code}}}}}currencySettings{baseCurrency{currencyCode}localCurrencies}catalogs(first:5){nodes{id title}}webPresences(first:5){nodes{id domain{host}subfolderSuffix defaultLocale{locale}alternateLocales{locale}}}}}shop{currencyCode ianaTimezone primaryDomain{host}}}
query PriceListsOverview{priceLists(first:25){nodes{id name currency parent{adjustment{type value}}catalog{id title}}}}
mutation CreateMarket($input:MarketCreateInput!){marketCreate(input:$input){market{id name status}userErrors{field message code}}}
# market: {"input":{"name":"Canada","status":"DRAFT","conditions":{"regionsCondition":{"regions":[{"countryCode":"CA"}]}}}}
mutation CreatePriceList($input:PriceListCreateInput!){priceListCreate(input:$input){priceList{id name currency parent{adjustment{type value}}}userErrors{field message code}}}
# pricelist: {"input":{"name":"Canada CAD","currency":"CAD","parent":{"adjustment":{"type":"PERCENTAGE_INCREASE","value":5}}}}
mutation SetFixedPrices($priceListId:ID!,$prices:[PriceListPriceInput!]!){priceListFixedPricesAdd(priceListId:$priceListId,prices:$prices){prices{variant{id sku}price{amount currencyCode}}userErrors{field message code}}}
# fixed: {"priceListId":"gid://shopify/PriceList/1","prices":[{"variantId":"gid://shopify/ProductVariant/11","price":{"amount":"65.00","currencyCode":"CAD"}}]}
query ShopLanguages{shopLocales{locale name primary published}availableLocales{isoCode name}}
mutation EnableLocale($locale:String!){shopLocaleEnable(locale:$locale){shopLocale{locale name published}userErrors{field message}}}
```
