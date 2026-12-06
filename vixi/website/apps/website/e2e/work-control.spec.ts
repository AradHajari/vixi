// Vixi AI for Work against a REAL local control (E3.9 smoke), not the mock: sign up, create a company workspace, a
// Space, upload a file, ask about it (cited answer), create a teammate from a starter kit, and decide its approval.
// Run: start services/control/scripts/dev-fake.ts (test Postgres + Redis, fake LiteLLM/embedder), then
//   E2E_CONTROL_URL=http://127.0.0.1:8790 E2E_DEV_HELPERS=http://127.0.0.1:8791 npx playwright test e2e/work-control.spec.ts --project=desktop
// Evidence: evidence/ENT-INT/*.png.
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const CONTROL = process.env.E2E_CONTROL_URL;
const HELPERS = process.env.E2E_DEV_HELPERS ?? (CONTROL ? CONTROL.replace(/:(\d+)$/, (_m, p) => `:${Number(p) + 1}`) : "");
const OUT = evidenceDir("ENT-INT", join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "evidence", "ENT-INT"));

async function shot(page: Page, name: string) {
  await expect(page.locator('[aria-live="polite"] > [role="status"]')).toHaveCount(0, { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
}

test.describe("Vixi AI for Work on real control", () => {
  test.skip(!CONTROL, "needs E2E_CONTROL_URL (a local control from scripts/dev-fake.ts)");
  test.describe.configure({ timeout: 240_000 });

  test("org → Space → upload → cited answer → teammate from a kit → approval", async ({ page }) => {
    const email = `smoke-${Date.now()}@globex-smoke.example`;
    // Sign up (control: real auth, the instance is provisioned by the FakeDriver).
    await page.goto("/signup");
    await page.getByLabel("Name").fill("Robin Ortega");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: /^Create my/ }).click();
    await page.waitForURL(/\/app/, { timeout: 60_000 });

    // Company workspace (POST /v1/orgs).
    await page.goto("/app/work/onboarding");
    await page.getByRole("button", { name: "Create team" }).click();
    await page.getByLabel("Company name").fill("Globex Smoke");
    await page.getByLabel("Work email domain").fill("globex-smoke.example");
    await page.getByRole("button", { name: "Create team" }).click();
    await expect(page.getByTestId("onboarding-step-2")).toBeVisible();
    await expect(page.getByTestId("txt-value")).toContainText("vixi-verify=");
    await shot(page, "01-onboarding-domain");
    await page.getByRole("button", { name: "Do this later" }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Globex Smoke", { timeout: 15_000 });
    await shot(page, "02-home");

    // A Space with an uploaded file.
    await page.goto("/app/work/spaces");
    await page.getByRole("button", { name: "New space" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("Field service");
    await dialog.getByLabel("Description").fill("Install guides and service intervals.");
    await dialog.getByRole("button", { name: "Create space" }).click();
    await expect(page.getByRole("heading", { name: "Field service", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Add source" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /Uploads/ }).click();
    await page.locator("#src-files").setInputFiles({ name: "service-intervals.md", mimeType: "text/markdown",
      buffer: Buffer.from("# Service intervals\n\nThe gripper on the R2 arm needs a service every 500 operating hours. The torque limit is 12 Nm.") });
    await page.getByRole("dialog").getByRole("button", { name: "Upload" }).click();
    await expect(page.getByTestId("source-row")).toContainText("1 doc", { timeout: 15_000 });
    await shot(page, "03-space-upload");

    // Ask: answered from the upload with a citation (FakeLlm stands in for Claude via LiteLLM).
    await page.goto("/app/work/ask");
    await page.getByLabel("Ask a question").fill("How often does the gripper on the R2 arm need a service?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const answer = page.getByTestId("answer").first();
    await expect(answer).toContainText("500 operating hours", { timeout: 30_000 });
    await expect(answer.getByTestId("source")).toContainText("service-intervals.md");
    await shot(page, "04-ask-cited");

    // A teammate from a starter kit (POST /v1/agents/from-kit): shadow mode.
    await page.goto("/app/work/teammates/new");
    await page.getByTestId("kit-finance-ap").click();
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Next" }).click();
    await shot(page, "05-teammate-review");
    await page.getByTestId("create-teammate").click();
    await expect(page.getByTestId("stage-stepper")).toBeVisible({ timeout: 20_000 });
    const agentId = page.url().split("/").pop()!;
    await shot(page, "06-teammate-shadow");
    // No reviewed proposals yet, so promotion is refused (409); the owner overrides (audited) to supervised.
    await page.getByTestId("promote").click();
    await expect(page.getByRole("alert").filter({ hasText: "reviewed proposals" })).toBeVisible();
    await page.getByTestId("override").click();
    await expect(page.getByTestId("stage-stepper").locator('[aria-current="step"]')).toContainText("Supervised");

    // The teammate asks for approval (its instance's policy hook); the owner approves it in the web app.
    const ask = await fetch(`${HELPERS}/agent-ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId }) });
    expect(ask.status).toBe(200);
    expect(((await ask.json()) as { decision: string }).decision).toBe("approve");
    await page.goto("/app/work/approvals");
    const card = page.getByTestId("approval").first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId("taint-banner")).toBeVisible();
    await shot(page, "07-approval-pending");
    await card.getByLabel("Note (optional)").fill("Checked the vendor and the amount");
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(card.getByTestId("approval-result")).toContainText("Approved");
    await shot(page, "08-approval-decided");

    // The decision is in the org audit log.
    await page.goto("/app/work/admin/audit");
    await expect(page.getByTestId("audit-row").filter({ hasText: "approved a request" })).toHaveCount(1, { timeout: 15_000 });
    await shot(page, "09-audit");
  });
});
