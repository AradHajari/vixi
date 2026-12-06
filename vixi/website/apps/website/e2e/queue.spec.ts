// The sign-up fixture waits through the capacity queue ("You're in line"): staging at capacity admits about one start a
// minute, and the live account suites used to fail at "creating" while the queued screen showed (QA round 2b).
// Mock only: the queue is simulated by answering GET /v1/instance with a queue position for a few seconds.
import { MOCK, expect, signUp, sleepInstance, test } from "./fixtures";

test("sign-up waits through the capacity queue, then reaches the chat", async ({ page }, info) => {
  test.skip(!MOCK, "simulated queue: mock API only");
  let until = 0;
  let queuedPolls = 0;
  // packages/mock-api has no /v1/orgs/mine yet (its 404 is console noise unrelated to the queue): answer as control does.
  await page.route(/\/v1\/orgs\/mine$/, (route) => route.fulfill({ json: { org: null } }));
  await page.route(/\/v1\/instance$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (!until) until = Date.now() + 4000;
    if (Date.now() > until) return route.fallback();
    queuedPolls++;
    await route.fulfill({ json: { status: "asleep", lastActiveAt: null, wokeAt: null, image: null, node: null, queue: { position: 3, etaSec: 120, since: new Date().toISOString() } } });
  });
  await signUp(page, info, "queue");
  expect(queuedPolls, "the queued screen was served").toBeGreaterThan(0);
  await expect(page.getByLabel("Message Vixi")).toBeVisible();
  await sleepInstance(page).catch(() => undefined);
});
