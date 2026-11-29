---
name: marketing
description: "Discount codes, automatic discounts, buy X get Y, free shipping, limited-time sales: create, limit, end and undo promotions."
version: 1.1.2
triggers: ["discount code", "automatic discount", "run a sale", coupon, "20% off", "free shipping offer", "end the promotion", "buy one get one", "make a promo code", "black friday sale", "percent off everything", "holiday discount"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, marketing-content, playbooks, customers]
---

# Marketing: discounts & sales

Follow `shopify/store-ops` safe-write protocol. Scope: `write_discounts`.

- **Timed sales**: prefer automatic discount with `endsAt` (no price writes, 1-call undo; note: doesn't change `price`, so theme sale badges may not show). Edit `price`/`compareAtPrice` (`shopify/catalog`) only if strikethrough prices are required.
- **Create**: codes (`discountCodeBasicCreate`, `discountCodeBxgyCreate`, `discountCodeFreeShippingCreate`) or automatic (`discountAutomaticBasicCreate`, `discountAutomaticBxgyCreate`, `discountAutomaticFreeShippingCreate`).
- **Targeting & stacking**: `context.customerSegments` (audience), `customerGets.items` (products/collections). Discounts don't stack unless `combinesWith` is set. Codes are unique per shop (never reuse with new meaning).
- **End/delete**: `discountCodeDeactivate` / `discountAutomaticDeactivate` (reversible via activate). Delete only on explicit request (HIGH risk).
- **Values/dates**: `percentage` is a FRACTION (`0.2` = 20%). Pass `startsAt`/`endsAt` in UTC; state back in shop timezone. Don't invent results/open rates. Playbooks: `shopify/playbooks` (`weekend-sale.md`, `win-back.md`).

Ref: `references/discounts.md`.
