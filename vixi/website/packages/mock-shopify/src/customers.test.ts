import { describe, expect, it } from "vitest";
import { gql, makeMock, NOW } from "./test-utils.js";

describe("customers", () => {
  it("create -> read -> update -> read -> delete", async () => {
    const m = makeMock();
    const c = await gql(m, `mutation { customerCreate(input: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: "+15551230000", tags: ["vip", "beta"], addresses: [{ address1: "1 Engine St", city: "London", countryCode: GB, zip: "N1" }], emailMarketingConsent: { marketingState: SUBSCRIBED, marketingOptInLevel: SINGLE_OPT_IN } }) { customer { id displayName email tags numberOfOrders amountSpent { amount currencyCode } defaultAddress { city country countryCodeV2 } emailMarketingConsent { marketingState } } userErrors { field message } } }`);
    expect(c.customerCreate.userErrors).toEqual([]);
    const cust = c.customerCreate.customer;
    expect(cust).toMatchObject({ displayName: "Ada Lovelace", tags: ["beta", "vip"], numberOfOrders: "0", amountSpent: { amount: "0.00", currencyCode: "USD" }, defaultAddress: { city: "London", country: "United Kingdom", countryCodeV2: "GB" }, emailMarketingConsent: { marketingState: "SUBSCRIBED" } });
    const u = await gql(m, `mutation { customerUpdate(input: { id: "${cust.id}", lastName: "King", tags: ["vip"], note: "VIP" }) { customer { displayName note tags } userErrors { message } } }`);
    expect(u.customerUpdate.customer).toEqual({ displayName: "Ada King", note: "VIP", tags: ["vip"] });
    expect((await gql(m, `{ customer(id: "${cust.id}") { displayName } }`)).customer.displayName).toBe("Ada King");
    const found = await gql(m, `{ customers(first: 5, query: "email:ada@example.com") { nodes { id } } byTag: customers(first: 50, query: "tag:vip") { nodes { tags } } }`);
    expect(found.customers.nodes.map((n: any) => n.id)).toEqual([cust.id]);
    expect(found.byTag.nodes.every((n: any) => n.tags.includes("vip"))).toBe(true);
    const del = await gql(m, `mutation { customerDelete(input: { id: "${cust.id}" }) { deletedCustomerId userErrors { message } } }`);
    expect(del.customerDelete.deletedCustomerId).toBe(cust.id);
    expect((await gql(m, `{ customer(id: "${cust.id}") { id } }`)).customer).toBeNull();
  });

  it("validates: nothing to identify the customer, bad email, duplicate email, unknown id", async () => {
    const m = makeMock();
    const run = (i: any) => gql(m, `mutation($i: CustomerInput!) { customerCreate(input: $i) { customer { id } userErrors { field message } } }`, { i });
    expect((await run({})).customerCreate.userErrors[0].message).toBe("A name, phone number, or email address must be present");
    expect((await run({ email: "not-an-email" })).customerCreate.userErrors[0]).toMatchObject({ field: ["email"], message: "Email is invalid" });
    const existing = (await gql(m, `{ customers(first: 1) { nodes { email } } }`)).customers.nodes[0].email;
    expect((await run({ email: existing.toUpperCase() })).customerCreate.userErrors[0].message).toBe("Email has already been taken");
    const upd = await gql(m, `mutation { customerUpdate(input: { id: "gid://shopify/Customer/404", firstName: "x" }) { userErrors { field message } } }`);
    expect(upd.customerUpdate.userErrors[0]).toMatchObject({ field: ["id"], message: "Customer does not exist" });
  });

  it("refuses to delete a customer that has orders", async () => {
    const m = makeMock();
    const c = (await gql(m, `{ customers(first: 1, query: "orders_count:>=1") { nodes { id } } }`)).customers.nodes[0];
    const del = await gql(m, `mutation { customerDelete(input: { id: "${c.id}" }) { deletedCustomerId userErrors { message } } }`);
    expect(del.customerDelete.deletedCustomerId).toBeNull();
    expect(del.customerDelete.userErrors[0].message).toMatch(/associated orders/);
  });

  it("lapsed customers: last order older than 30 days", async () => {
    const m = makeMock();
    const d = await gql(m, `{ customers(first: 100, query: "orders_count:>=1") { nodes { displayName lastOrder { createdAt } } } }`);
    const cutoff = NOW - 30 * 86_400_000;
    const lapsed = d.customers.nodes.filter((c: any) => Date.parse(c.lastOrder.createdAt) < cutoff);
    const recent = d.customers.nodes.filter((c: any) => Date.parse(c.lastOrder.createdAt) >= cutoff);
    expect(lapsed.length).toBeGreaterThan(3);
    expect(recent.length).toBeGreaterThan(3);
  });
});

describe("segments", () => {
  it("lists, creates, updates and deletes segments with validation", async () => {
    const m = makeMock();
    expect((await gql(m, `{ segments(first: 10) { nodes { name } } segmentsCount { count } }`)).segmentsCount.count).toBe(3);
    const c = await gql(m, `mutation { segmentCreate(name: "Big spenders", query: "amount_spent > 500") { segment { id name query } userErrors { message } } }`);
    const seg = c.segmentCreate.segment;
    expect(seg.name).toBe("Big spenders");
    const dup = await gql(m, `mutation { segmentCreate(name: "Big spenders", query: "amount_spent > 1") { segment { id } userErrors { field message } } }`);
    expect(dup.segmentCreate.userErrors[0]).toMatchObject({ field: ["name"], message: "Name has already been taken" });
    const bad = await gql(m, `mutation { segmentCreate(name: "x", query: "") { userErrors { field } } }`);
    expect(bad.segmentCreate.userErrors[0].field).toEqual(["query"]);
    const u = await gql(m, `mutation { segmentUpdate(id: "${seg.id}", name: "Whales") { segment { name } } }`);
    expect(u.segmentUpdate.segment.name).toBe("Whales");
    const del = await gql(m, `mutation { segmentDelete(id: "${seg.id}") { deletedSegmentId } }`);
    expect(del.segmentDelete.deletedSegmentId).toBe(seg.id);
    expect((await gql(m, `{ segment(id: "${seg.id}") { id } }`)).segment).toBeNull();
  });
});

describe("discounts", () => {
  const DISC = `... on DiscountCodeBasic { title status summary usageLimit startsAt endsAt codes(first: 5) { nodes { code } } customerGets { value { __typename ... on DiscountPercentage { percentage } ... on DiscountAmount { amount { amount } } } items { __typename } } minimumRequirement { __typename ... on DiscountMinimumSubtotal { greaterThanOrEqualToSubtotal { amount } } } }`;

  it("lists seeded discounts with live status", async () => {
    const m = makeMock();
    const d = await gql(m, `{ codeDiscountNodes(first: 10) { nodes { id codeDiscount { __typename ${DISC} } } } discountNodes(first: 10, query: "status:active") { nodes { id } } }`);
    const byCode = Object.fromEntries(d.codeDiscountNodes.nodes.map((n: any) => [n.codeDiscount.codes.nodes[0].code, n.codeDiscount.status]));
    expect(byCode).toEqual({ WELCOME10: "ACTIVE", SUMMER20: "EXPIRED" });
    expect(d.discountNodes.nodes).toHaveLength(2);
    const byCodeNode = await gql(m, `{ codeDiscountNodeByCode(code: "welcome10") { id } }`);
    expect(byCodeNode.codeDiscountNodeByCode.id).toBe(d.codeDiscountNodes.nodes[0].id);
  });

  it("discountCodeBasicCreate -> read -> update -> delete", async () => {
    const m = makeMock();
    const create = await gql(m, `mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id codeDiscount { ${DISC} } } userErrors { field message code } } }`, {
      d: { title: "Spring 15", code: "SPRING15", startsAt: "2026-10-01T00:00:00Z", endsAt: "2027-01-01T00:00:00Z", usageLimit: 100, customerGets: { value: { percentage: 0.15 }, items: { all: true } }, minimumRequirement: { subtotal: { greaterThanOrEqualToSubtotal: "40.00" } }, combinesWith: { shippingDiscounts: true } },
    });
    expect(create.discountCodeBasicCreate.userErrors).toEqual([]);
    const node = create.discountCodeBasicCreate.codeDiscountNode;
    expect(node.codeDiscount).toMatchObject({ title: "Spring 15", status: "ACTIVE", usageLimit: 100, codes: { nodes: [{ code: "SPRING15" }] }, customerGets: { value: { __typename: "DiscountPercentage", percentage: 0.15 }, items: { __typename: "AllDiscountItems" } } });
    expect(node.codeDiscount.summary).toContain("15% off");
    expect(node.codeDiscount.minimumRequirement.greaterThanOrEqualToSubtotal.amount).toBe("40.00");
    const upd = await gql(m, `mutation($id: ID!, $d: DiscountCodeBasicInput!) { discountCodeBasicUpdate(id: $id, basicCodeDiscount: $d) { codeDiscountNode { codeDiscount { ${DISC} } } userErrors { message } } }`, {
      id: node.id, d: { title: "Spring 20", customerGets: { value: { percentage: 0.2 }, items: { all: true } } },
    });
    expect(upd.discountCodeBasicUpdate.userErrors).toEqual([]);
    expect(upd.discountCodeBasicUpdate.codeDiscountNode.codeDiscount).toMatchObject({ title: "Spring 20", codes: { nodes: [{ code: "SPRING15" }] }, customerGets: { value: { percentage: 0.2 } } });
    const del = await gql(m, `mutation { discountCodeDelete(id: "${node.id}") { deletedCodeDiscountId userErrors { message } } }`);
    expect(del.discountCodeDelete.deletedCodeDiscountId).toBe(node.id);
    expect((await gql(m, `{ codeDiscountNode(id: "${node.id}") { id } }`)).codeDiscountNode).toBeNull();
  });

  it("validates discounts like Shopify", async () => {
    const m = makeMock();
    const run = (d: any) => gql(m, `mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message code } } }`, { d });
    const good = { title: "T", code: "OK123", customerGets: { value: { percentage: 0.1 }, items: { all: true } } };
    expect((await run({ ...good, title: "" })).discountCodeBasicCreate.userErrors[0]).toMatchObject({ field: ["basicCodeDiscount", "title"], message: "Title can't be blank" });
    expect((await run({ ...good, code: "WELCOME10" })).discountCodeBasicCreate.userErrors[0]).toMatchObject({ field: ["basicCodeDiscount", "code"], code: "TAKEN" });
    expect((await run({ ...good, customerGets: { value: { percentage: 1.5 }, items: { all: true } } })).discountCodeBasicCreate.userErrors[0]).toMatchObject({ code: "VALUE_OUTSIDE_RANGE" });
    expect((await run({ ...good, startsAt: "2026-10-10T00:00:00Z", endsAt: "2026-10-01T00:00:00Z" })).discountCodeBasicCreate.userErrors[0].code).toBe("END_DATE_BEFORE_START_DATE");
    expect((await run({ ...good, code: "has space" })).discountCodeBasicCreate.userErrors[0].message).toMatch(/whitespace/);
  });

  it("creates automatic discounts with amount value and product scope", async () => {
    const m = makeMock();
    const p = (await gql(m, `{ products(first: 1) { nodes { id } } }`)).products.nodes[0].id;
    const r = await gql(m, `mutation($d: DiscountAutomaticBasicInput!) { discountAutomaticBasicCreate(automaticBasicDiscount: $d) { automaticDiscountNode { id automaticDiscount { ... on DiscountAutomaticBasic { title status customerGets { value { ... on DiscountAmount { amount { amount } appliesOnEachItem } } items { __typename ... on DiscountProducts { products(first: 3) { nodes { id } } } } } } } } userErrors { message } } }`, {
      d: { title: "$5 off tee", startsAt: "2026-10-01T00:00:00Z", customerGets: { value: { discountAmount: { amount: "5.00", appliesOnEachItem: true } }, items: { products: { productsToAdd: [p] } } } },
    });
    expect(r.discountAutomaticBasicCreate.userErrors).toEqual([]);
    const d = r.discountAutomaticBasicCreate.automaticDiscountNode.automaticDiscount;
    expect(d.customerGets.value).toEqual({ amount: { amount: "5.00" }, appliesOnEachItem: true });
    expect(d.customerGets.items.products.nodes[0].id).toBe(p);
    const del = await gql(m, `mutation { discountAutomaticDelete(id: "${r.discountAutomaticBasicCreate.automaticDiscountNode.id}") { deletedAutomaticDiscountId } }`);
    expect(del.discountAutomaticDelete.deletedAutomaticDiscountId).toBeTruthy();
  });

  it("deactivating a code discount expires it", async () => {
    const m = makeMock();
    const id = (await gql(m, `{ codeDiscountNodeByCode(code: "WELCOME10") { id } }`)).codeDiscountNodeByCode.id;
    await gql(m, `mutation { discountCodeDeactivate(id: "${id}") { codeDiscountNode { id } userErrors { message } } }`);
    const s = await gql(m, `{ codeDiscountNode(id: "${id}") { codeDiscount { ... on DiscountCodeBasic { status } } } }`);
    expect(s.codeDiscountNode.codeDiscount.status).toBe("EXPIRED");
  });
});

describe("gift cards", () => {
  it("creates, reads and disables a gift card", async () => {
    const m = makeMock();
    const c = await gql(m, `mutation { giftCardCreate(input: { initialValue: "25.00", code: "ABCD1234EFGH", note: "bday" }) { giftCard { id lastCharacters enabled initialValue { amount } balance { amount currencyCode } } giftCardCode userErrors { field message } } }`);
    expect(c.giftCardCreate.userErrors).toEqual([]);
    expect(c.giftCardCreate.giftCardCode).toBe("abcd1234efgh");
    expect(c.giftCardCreate.giftCard).toMatchObject({ lastCharacters: "efgh", enabled: true, balance: { amount: "25.00", currencyCode: "USD" } });
    const id = c.giftCardCreate.giftCard.id;
    expect((await gql(m, `{ giftCards(first: 10, query: "status:enabled") { nodes { id } } }`)).giftCards.nodes.map((n: any) => n.id)).toContain(id);
    const off = await gql(m, `mutation { giftCardDeactivate(id: "${id}") { giftCard { enabled deactivatedAt } userErrors { message } } }`);
    expect(off.giftCardDeactivate.giftCard.enabled).toBe(false);
    expect(off.giftCardDeactivate.giftCard.deactivatedAt).not.toBeNull();
    const again = await gql(m, `mutation { giftCardDeactivate(id: "${id}") { userErrors { message } } }`);
    expect(again.giftCardDeactivate.userErrors[0].message).toMatch(/already deactivated/);
    const bad = await gql(m, `mutation { giftCardCreate(input: { initialValue: "0" }) { userErrors { field message } } }`);
    expect(bad.giftCardCreate.userErrors[0]).toMatchObject({ field: ["input", "initialValue"] });
  });
});
