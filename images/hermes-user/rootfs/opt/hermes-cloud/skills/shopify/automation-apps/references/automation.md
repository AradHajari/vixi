# Automation, Flow, Functions, webhooks & apps

State clearly what Vixi does vs merchant in Shopify vs app developer:
- **Shopify Flow**: no Admin GraphQL mutation to create/edit workflows. Vixi writes the spec (trigger, conditions, actions, tag/metafield names) and sets up metafield definitions, tags, and segments; merchant builds in Apps > Flow. Vixi does not react to live Shopify events (use `schedule/reminders` for Vixi schedules).
- **Tag/metafield pattern**: Vixi sets tag/metafield -> Flow, segment (`customer_tags CONTAINS 'winback-2026-10'`), smart collection (`TAG EQUALS sale-weekend`), segment discount, or theme reacts (reversible in History).
- **Webhooks**: `webhookSubscriptionCreate` targets a merchant-provided HTTPS URL or cloud queue URI (no inbound endpoint here; app-level webhooks = developer task). Always list existing subscriptions first.
- **Functions & checkout**: discount/delivery/payment/cart-transform/validation customizations are compiled app Functions. Vixi lists/toggles existing ones; new Functions = `shopify/store-ops` Coding work + non-core `write_*_customizations` scopes + Partner deploy. Checkout HTML isn't editable (use checkout branding or Functions/extensions).
- **Third-party apps**: settings/billing/data (3PL fulfillments, reviews, loyalty, subscriptions) belong to that app.

```graphql
query DefinitionsForAutomation { metafieldDefinitions(ownerType: PRODUCT, first: 25) { nodes { id namespace key name type { name } } } }
mutation DefineMetafield($definition: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $definition) { createdDefinition { id namespace key name type { name } } userErrors { field message code } } }
# def: {"definition":{"name":"Reorder point","namespace":"custom","key":"reorder_point","type":"number_integer","ownerType":"PRODUCT","description":"Reorder threshold."}}
query ListWebhooks { webhookSubscriptions(first: 25) { nodes { id topic uri format createdAt } } }
query InstalledFunctions { shopifyFunctions(first: 25) { nodes { id title apiType handle app { title } } } deliveryCustomizations(first: 10) { nodes { id title enabled } } }
query WhatAmIConnectedAs { currentAppInstallation { id accessScopes { handle } app { title } } shop { name myshopifyDomain plan { displayName shopifyPlus } } }
```
