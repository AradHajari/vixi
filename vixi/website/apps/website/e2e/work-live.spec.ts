// E5.4 / E5.5: Vixi AI for Work on a DEPLOYED environment (real control, Bedrock, R2). Not run in CI and skipped
// unless E2E_WORK_LIVE=1. /teams (every product clip loads and plays), /pricing#teams ($20 / $50 a seat month to
// month), sign-up with plan=work → onboarding (company, upload a handbook) → Work home → Ask → cited answer.
// Afterwards the new account's instance is put to sleep (staging caps awake instances).
//   E2E_WORK_LIVE=1 E2E_BASE_URL=https://app-staging.tavix.dev npx playwright test e2e/work-live.spec.ts --project=desktop
// Screenshots: evidence/ENT-STAGING/ (EVIDENCE_DIR overrides).
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { apiAs } from "./fixtures";

const LIVE = process.env.E2E_WORK_LIVE === "1" && !!process.env.E2E_BASE_URL;
const OUT = process.env.EVIDENCE_DIR ?? evidenceDir("ENT-STAGING", join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "evidence", "ENT-STAGING"));
const CLIPS = ["ask", "teammates", "workflows", "exposure"];

async function shot(page: Page, name: string, fullPage = false) {
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage });
}

test.describe("Vixi AI for Work live", () => {
  test.skip(!LIVE, "needs E2E_WORK_LIVE=1 and E2E_BASE_URL (a deployed web host)");
  test.describe.configure({ timeout: 300_000, mode: "serial" });

  // The recorded product clips left the page when /teams became /enterprise (the demo gallery replaced them).
  test.skip("/enterprise: product clips load and play", async ({ page }) => {
    const failed: string[] = [];
    page.on("response", (r) => { if (r.url().includes("/brand/video/work/") && r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
    await page.goto("/teams");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shot(page, "01-teams-hero");
    const runs = page.locator("[data-product-run]");
    const n = await runs.count();
    expect(n).toBeGreaterThanOrEqual(CLIPS.length);
    for (let i = 0; i < n; i++) {
      const fig = runs.nth(i);
      await fig.scrollIntoViewIfNeeded();
      const video = fig.locator("video");
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 0.3), { timeout: 20_000 }).toBe(true);
      if (i < 4) { await fig.evaluate((el) => el.scrollIntoView({ block: "center" })); await shot(page, `02-teams-clip-${i + 1}`); }
    }
    expect(failed, "video requests that failed").toEqual([]);
  });

  test("/pricing#teams: Team $20, Business $50 a seat month to month", async ({ page }) => {
    await page.goto("/pricing#teams");
    const teams = page.locator("#teams");
    await expect(teams.getByRole("region", { name: "Team" })).toContainText("$20 month to month");
    await expect(teams.getByRole("region", { name: "Business" })).toContainText("$50 month to month");
    await teams.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await teams.screenshot({ path: join(OUT, "03-pricing-teams.png") });
  });

  test("sign up with plan=work → onboarding → Work home → ask a cited question", async ({ page }) => {
    const stamp = Date.now();
    const codename = `OSPREY-${stamp.toString(36).toUpperCase().slice(-5)}`;
    await page.goto("/signup?plan=work");
    await page.getByLabel("Name").fill("Live Eval Owner");
    await page.getByLabel("Email").fill(`eval+work-web-${stamp}@tavix.test`);
    await page.getByLabel("Password").fill(`Live-${stamp}-pw!`);
    await shot(page, "04-signup-plan-work");
    await page.getByRole("button", { name: /^Create my/ }).click();
    try {
      await expect(page).toHaveURL(/\/app\/work\/onboarding\?plan=team/, { timeout: 60_000 });
      await expect(page.getByTestId("onboarding-step-1")).toBeVisible();
      await page.getByLabel("Company name").fill(`Live Eval ${stamp % 100000}`);
      await shot(page, "05-onboarding-company");
      await page.getByRole("button", { name: "Create team" }).click();
      await expect(page.getByTestId("onboarding-step-2")).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: /Do this later|Continue/ }).click();
      await expect(page.getByTestId("onboarding-step-3")).toBeVisible();
      await page.locator("#ob-files").setInputFiles({ name: "field-handbook.md", mimeType: "text/markdown",
        buffer: Buffer.from(`# Field handbook\n\nThe service codename for the R2 arm is ${codename}. The gripper needs a service every 500 operating hours.`) });
      await expect(page.getByTestId("connected-upload")).toContainText("1 file", { timeout: 30_000 });
      await shot(page, "06-onboarding-upload");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByTestId("onboarding-step-4")).toBeVisible();
      await page.getByRole("button", { name: "Skip", exact: true }).click();
      await expect(page.getByTestId("onboarding-step-5")).toBeVisible();
      await page.getByRole("button", { name: "Skip for now" }).click();
      await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText(`Live Eval ${stamp % 100000}`, { timeout: 30_000 });
      await shot(page, "07-work-home");

      await page.goto("/app/work/ask");
      // Real ingest (Bedrock Titan) may take a moment after the upload: ask until the handbook answers.
      const answer = page.getByTestId("answer").first();
      await expect.poll(async () => {
        await page.getByLabel("Ask a question").fill("What is the service codename for the R2 arm?");
        await page.getByRole("button", { name: "Ask", exact: true }).click();
        await expect(answer).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(1500);
        return (await answer.innerText()).includes(codename);
      }, { timeout: 180_000, intervals: [5000] }).toBe(true);
      await expect(answer.getByTestId("source").first()).toContainText("field-handbook.md");
      await expect(answer).not.toContainText("CONFIDENCE"); // the model's confidence marker never reaches the answer
      await shot(page, "08-ask-cited");
    } finally {
      await apiAs(page, "POST", "/v1/instance/sleep", { force: true }).catch(() => undefined);
    }
  });
});
