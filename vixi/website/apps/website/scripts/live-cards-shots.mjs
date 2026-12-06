#!/usr/bin/env node
// Screenshots of the live cards against the mock agent (no model, no account): signs up on the mock, sends
// "live cards" (gallery), then the merge flow (open a file, pick per hunk, Resolve, hold Merge).
//   pnpm --filter @hermes/mock-api start            (or MOCK_API_PORT=4110 MOCK_EDGE_PORT=4111 …)
//   next dev -p 3100 with NEXT_PUBLIC_HERMES_API_URL pointing at it
//   node scripts/live-cards-shots.mjs [baseUrl] [outDir]     (BROWSER=webkit for the Mac app's engine)
import { chromium, webkit } from "@playwright/test";
import { mkdirSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:3100";
const out = process.argv[3] ?? "/tmp/live-cards";
mkdirSync(out, { recursive: true });
const engine = process.env.BROWSER === "webkit" ? webkit : chromium;
const browser = await engine.launch();
const errors = [];

for (const [name, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ baseURL: base, viewport, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}/${scheme}: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`${name}/${scheme} console: ${m.text()}`); });
    page.on("requestfailed", (r) => errors.push(`${name}/${scheme} failed: ${r.url()} ${r.failure()?.errorText}`));
    await page.goto("/signup");
    await page.getByLabel("Name").fill("Card Tester");
    await page.getByLabel("Email").fill(`cards-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}@hermes.test`);
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    const box = page.getByLabel("Message Vixi");
    await box.waitFor({ timeout: 90_000 });
    await page.evaluate((s) => document.documentElement.setAttribute("data-theme", s), scheme);

    const say = async (text) => {
      const before = await page.locator('[data-role="assistant"][data-status="done"]').count();
      await box.fill(text);
      await box.press("Enter");
      try { await page.locator('[data-role="assistant"][data-status="done"]').nth(before).waitFor({ timeout: 45_000 }); }
      catch (e) { await page.screenshot({ path: `${out}/${name}-${scheme}-FAILED.png` }); console.log(errors.join("\n")); throw e; }
      await page.waitForTimeout(400);
    };
    await say("show me the live cards");
    const cards = page.getByTestId("live-card");
    const n = await cards.count();
    for (let i = 0; i < n; i++) {
      await cards.nth(i).scrollIntoViewIfNeeded();
      await cards.nth(i).screenshot({ path: `${out}/${name}-${scheme}-card${i}.png` });
    }

    if (scheme === "light") {
      // The merge flow, in a new chat.
      await page.goto("/app");
      await box.waitFor();
      await say("merge feature into main");
      const card = page.getByTestId("live-card").last();
      await card.screenshot({ path: `${out}/${name}-merge-1-conflict.png` });
      await card.getByTestId("live-diff-row").first().click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("radio", { name: "Keep both" }).first().click();
      await sheet.getByRole("radio", { name: "Edit" }).nth(1).click();
      await sheet.locator("textarea").fill("  sessions.revoke(session.id);\n  audit(\"logout\", session.userId);");
      await sheet.getByRole("button", { name: "Save" }).click();
      await page.screenshot({ path: `${out}/${name}-merge-2-sheet.png` });
      await sheet.getByRole("button", { name: "Done" }).click();
      await card.getByRole("button", { name: "Resolve", exact: true }).click();
      await page.locator('[data-role="assistant"][data-status="done"]').last().waitFor();
      await page.waitForTimeout(500);
      await card.screenshot({ path: `${out}/${name}-merge-3-resolved.png` });
      const hold = card.getByTestId("live-hold");
      const b = await hold.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(500);
      await card.screenshot({ path: `${out}/${name}-merge-4-holding.png` });
      await page.waitForTimeout(700);
      await page.mouse.up();
      await page.locator('[data-role="assistant"][data-status="done"]').last().waitFor();
      await page.waitForTimeout(800);
      await card.screenshot({ path: `${out}/${name}-merge-5-merged.png` });
      await page.screenshot({ path: `${out}/${name}-merge-thread.png`, fullPage: false });
    }
    await ctx.close();
  }
}
await browser.close();
console.log(errors.length ? `page errors:\n${errors.join("\n")}` : "no page errors", `→ ${out}`);
