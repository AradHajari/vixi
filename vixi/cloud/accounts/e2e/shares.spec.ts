import { expect, test, type Page } from "@playwright/test";
import { firstUrl, waitForMail } from "./stack";

/**
 * Public share links (vixi/CONTRACT.md "Share links"), through the browser: a signed-in owner makes a
 * chat link and a file link, a stranger reads them without an account, the owner stops sharing from
 * /links, and the page then says the link is gone. Runs against the dev stack, or against a bare
 * `next dev` with VIXI_REQUIRE_EMAIL_VERIFICATION=false and VIXI_SHARES_DIR set (no mail step then).
 */

test.describe.configure({ mode: "serial" });

const run = Date.now().toString(36);
const owner = { name: "Grace Hopper", email: `grace+${run}@example.com`, password: "correct horse battery staple" };

interface Share {
  id: string;
  url: string;
  state: string;
}

let chat: Share;
let file: Share;

async function signUp(page: Page): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(owner.name);
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-up"));
  if (new URL(page.url()).pathname.startsWith("/verify")) {
    const mail = await waitForMail(owner.email, /confirm/i);
    await page.goto(firstUrl(mail.text));
  }
}

/** A share URL on whatever host the test runs against (the service builds it from VIXI_BASE_URL). */
const path = (url: string) => new URL(url).pathname;

test("the owner shares a chat and a file", async ({ page }) => {
  await signUp(page);

  const made = await page.request.post("/api/shares", {
    data: {
      kind: "chat",
      sessionId: "e2e-session",
      chat: {
        v: 1,
        title: "Trip to Lisbon",
        messages: [
          { role: "user", text: "Plan **three days** in Lisbon" },
          { role: "assistant", text: "Day 1: Alfama.\n\n- Tram 28\n- <script>alert(1)</script>", tools: ["web_search"] },
        ],
      },
    },
  });
  expect(made.status()).toBe(201);
  chat = (await made.json()) as Share;
  expect(chat.url).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);

  const upload = await page.request.post("/api/shares", {
    data: {
      kind: "file",
      expiresInDays: 7,
      file: { name: "notes.txt", mime: "text/plain", data: Buffer.from("packing list\n").toString("base64") },
    },
  });
  expect(upload.status()).toBe(201);
  file = (await upload.json()) as Share;
});

test("anyone with the link reads it, without an account", async ({ browser }) => {
  const stranger = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();

  const res = await stranger.goto(path(chat.url));
  expect(res?.status()).toBe(200);
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  await expect(stranger.getByRole("heading", { name: "Trip to Lisbon" })).toBeVisible();
  await expect(stranger.getByText("three days")).toBeVisible();
  await expect(stranger.getByText("Tram 28")).toBeVisible();
  await expect(stranger.getByText("web_search")).toBeVisible();
  // Markdown is rendered as elements, never as markup.
  expect(await stranger.locator("script", { hasText: "alert(1)" }).count()).toBe(0);

  await stranger.goto(path(file.url));
  await expect(stranger.getByText("packing list")).toBeVisible();
  const raw = await stranger.request.get(`${path(file.url)}/raw`);
  expect(raw.status()).toBe(200);
  expect(raw.headers()["content-security-policy"]).toContain("sandbox");
  expect(await raw.text()).toBe("packing list\n");

  await stranger.context().close();
});

test("the owner stops sharing from Shared links, and the link stops working", async ({ page, browser }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));

  await page.goto("/links");
  const list = page.getByTestId("share-list");
  await expect(list.getByText("Trip to Lisbon")).toBeVisible();
  await expect(list.getByText("notes.txt")).toBeVisible();

  const row = list.locator("li", { hasText: "Trip to Lisbon" });
  await row.getByRole("button", { name: "Stop sharing" }).click();
  await expect(row.getByText(/^Stopped ·/)).toBeVisible();
  await expect(row.getByRole("button", { name: "Stop sharing" })).toHaveCount(0);

  const stranger = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await stranger.goto(path(chat.url));
  await expect(stranger.getByTestId("share-unavailable")).toContainText("This link isn't available");
  await expect(stranger.getByText("three days")).toHaveCount(0);
  // The file link is untouched.
  expect((await stranger.request.get(`${path(file.url)}/raw`)).status()).toBe(200);
  await stranger.context().close();
});
