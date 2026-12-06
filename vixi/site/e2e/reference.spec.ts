import { expect, test } from "@playwright/test";

/** The paths the apps link to beyond the marketing pages: reference docs and the CLI installers (vixi/links checks the list). */
test("reference docs render, branded", async ({ page }) => {
  await page.goto("/docs/user-guide/messaging/telegram");
  await expect(page.locator("h1")).toHaveText("Telegram");
  // The page body, without the MIT credit line (which names the upstream project on purpose).
  const body = (await page.locator("article").innerText()).replace(/Adapted from the .*$/m, "");
  expect(body).toContain("Vixi");
  expect(body).not.toMatch(/Hermes Agent|hermes-agent\.nousresearch\.com/);
});

test("section folders, renamed pages and excluded pages all answer", async ({ request, page }) => {
  for (const p of ["/docs/user-guide", "/docs/guides/build-a-hermes-plugin", "/docs/reference/cli-commands", "/docs/llms.txt", "/docs/search-index.json"]) {
    expect((await request.get(p)).status(), p).toBe(200);
  }
  await page.goto("/docs/user-guide/features/tool-gateway");
  await expect(page.locator("article")).toContainText("does not include");
});

test("the CLI installers are served as text and install Vixi", async ({ request }) => {
  for (const name of ["install.sh", "install.ps1", "install.cmd"]) {
    const res = await request.get(`/${name}`);
    expect(res.status(), name).toBe(200);
    expect(res.headers()["content-type"], name).toContain("text/plain");
    const text = await res.text();
    expect(text, name).not.toMatch(/NousResearch\/hermes-agent|hermes-agent\.nousresearch\.com/i);
  }
  expect(await (await request.get("/install.sh")).text()).toContain("https://github.com/AradHajari/vixi.git");
});
