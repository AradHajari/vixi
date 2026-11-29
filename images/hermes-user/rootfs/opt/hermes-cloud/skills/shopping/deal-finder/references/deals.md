# Deal hunting: sources, reading, trust

Major sales: Black Friday (last Fri of Nov) & Cyber Monday (~2 weeks around day, CA/US); Boxing Day (Dec 26, CA); Prime Day (Jul). `{q}` = URL-encoded query.

| Lane | Where | Read | Trust |
|---|---|---|---|
| Store sales | bestbuy.ca/en-ca/collection/... ("on sale"), amazon.ca/deals, walmart.ca/en/flyer, staples.ca/collections/deals, canadacomputers.com/en/promotions, memoryexpress.com (flyer), costco.ca ("savings"), brand store | sale price, end date, "was" price, stock | Store page is source of truth for price/stock. |
| Deal forums | forums.redflagdeals.com/hot-deals-f9/ (CA), slickdeals.net/newsearch.php?q={q} (US) | title price, date, votes, replies ("dead", "price matched", "OOS") | Last 14 days, upvoted; verify on store page before quoting. |
| Price history | ca.camelcamelcamel.com/product/<ASIN> (CA) or camelcamelcamel.com/product/<ASIN> (US): Lowest Ever, Average, 3-mo range; RFD/Slickdeals for non-Amazon | `typical_price`, `low_price` | Public product pages allowed by robots.txt (`use=reference`); link page read. Skip CCC search pages & Keepa app. Blank (`-`) = no data—never invent history. |
| Used / open box | kijiji.ca/b-<city>/{q}/k0l<loc>, <city>.craigslist.org/search/sss?query={q}, ebay.ca/sch/i.html?_nkw={q}&LH_ItemCondition=3000, Best Buy open box | price, condition, listing date, seller name + member since, area | Facebook Marketplace: user's signed-in browser (`user_browser_open`) only, human pace—never scrape or open in cloud browser. |
| Refurbished | backmarket.ca, brand certified refurb, Amazon Renewed | grade, warranty, battery | ≥1 yr warranty counts as reliable. |

## Inputs to `shop_rank`
- **Distance:** `maps` from user address/postcode to listing neighbourhood/postal prefix (km). No area given → "area not given", never guess.
- **Seller reliability:** stores = product rating/reviews + "Sold by" (check 3P seller rating on Amazon/Walmart/Best Buy); marketplaces = seller rating/count, `account_age_days`, item count, listing text in `notes` (flags deposits, gift cards, shipping-only "local", <50% market price).
- **Return windows (`return_days`; verify on page, holiday extensions apply):** Amazon.ca 30, Best Buy CA 15 (30 members), Walmart.ca 30-90, Costco electronics 90, Staples 14-30, private/marketplaces 0 (final sale).
