---
name: automation-apps
description: "Flow, Functions, webhooks, apps, 'can Shopify do X automatically': what automation exists and its limits."
version: 1.1.2
triggers: [automate, "shopify flow", webhook, "which app", "can shopify do this automatically", "shopify functions", "automatically when an order comes in", "install an app on shopify"]
tools: [shop_context, shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, content, marketing, schedule-reminders]
---

# Automation, Flow, Functions, webhooks, apps

Follow `shopify/store-ops` safe-write protocol.

- **Shopify Flow**: cannot create/edit/view workflows. Write a spec (trigger, conditions, actions, exact tag/metafield names) and prep those tags/metafields; merchant builds in Apps > Flow. Never claim a Flow template exists/is installed.
- **Schedules**: use `schedule/reminders` — clarify it is a Vixi scheduled task (what/when), never promise "I will watch your store".
- **Reactive pattern**: write tag/metafield -> segment, smart collection rule, segment-limited discount, Flow trigger, or theme reacts. Define tags once with exact spelling.
- **Webhooks**: `webhookSubscriptionCreate` only to a merchant-provided receiver URL (no inbound endpoint here); list `webhookSubscriptions` first.
- **Functions** (discount/delivery/payment/cart transform/validation): list (`shopifyFunctions`) & toggle existing ones (`write_*_customizations` outside core scopes — check `shop_context`). New Functions = app dev work (`shopify/store-ops` Coding work).
- **Out of reach**: checkout HTML, payments, ads, 3rd-party app data (reviews/loyalty/subscriptions) -> offer branding/Functions/copy/audiences or point to app. Timed sales -> discount with `endsAt` (`shopify/marketing`).

Ref: `references/automation.md`.
