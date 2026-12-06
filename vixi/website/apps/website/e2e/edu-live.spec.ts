// Vixi AI for Education against a live deployment (staging, then production; docs/runbooks/education-release.md):
// real agent, real models, real blob store. Four flows, desktop only (one live run; the mobile layout is covered
// against the mock by edu-onboarding / edu-personal / capture / chat-edu):
//   1. student: /for/students → hero CTA → /signup?for=student → chat → "make flashcards on photosynthesis" → the
//      deck card (tavix-deck) → Study now → /app?study=deck:<id> overlay → flip + rate a card.
//   2. teacher: attach 2 handwritten worksheet photos (evals/fixtures/edu) → grade with a rubric → batch card
//      (tavix-batch) → /app?grade=<id> review overlay → Export CSV (header row). Grading is a paid-plan feature
//      (Free gets 403 upgrade_required), so this runs as the staging admin (complimentary Pro): E2E_ADMIN_PASSWORD
//      (Keychain hermes-agent/E2E_ADMIN_PASSWORD; E2E_ADMIN_EMAIL defaults to e2e-admin@hermes.test). Skipped without it.
//      A fresh ?for=teacher sign-up still checks the teacher role and suggestions.
//   3. phone capture: composer "+" → Use phone camera → the /c/<token> link opened in a second (phone) context with
//      Chrome's fake camera → shutter → send → the laptop sheet shows the photo → Done → attachment chip.
//   4. Socratic chip: study mode Socratic → the chat stream request carries metadata.edu.mode = "socratic".
// Every account's instance is put to sleep afterwards (staging caps awake instances at 15): the shared worker account
// by the `account` fixture, the others in `finally` here.
//   sh apps/website/scripts/e2e-staging.sh e2e/edu-live.spec.ts --project=desktop
//   E2E_ADMIN_PASSWORD="$(security find-generic-password -s hermes-agent -a E2E_ADMIN_PASSWORD -w)" sh apps/website/scripts/e2e-staging.sh e2e/edu-live.spec.ts --project=desktop
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devices, type Browser, type Page, type TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, REPLY_TIMEOUT, apiAs, expect, newContext, shot, sleepInstance, test, uniqueEmail } from "./fixtures";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../evals/fixtures/edu");
const PASSWORD = "correct-horse-42";
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "e2e-admin@hermes.test";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";
/** Origin of capture links (control APP_ORIGIN); defaults to the site under test. */
const CAPTURE_ORIGIN = process.env.E2E_CAPTURE_ORIGIN ?? (process.env.E2E_BASE_URL ? new URL(process.env.E2E_BASE_URL).origin : "");
/** A real agent turn that makes a deck or grades photos takes several tool calls. */
const AGENT_TIMEOUT = REPLY_TIMEOUT * 3;

// Chrome's fake camera for the phone context (and no permission prompt). Worker-scoped, so set for the whole file.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }, acceptDownloads: true });

const box = (page: Page) => page.getByLabel("Message Vixi");
/**
 * A fresh account lands on the first-run welcome (School preselected with the sign-up role); Continue leads to the role's
 * starters. A deployment without the welcome yet shows the starters straight away.
 */
async function passWelcome(page: Page, who: "teacher" | "student") {
  const welcome = page.getByTestId("first-run");
  await expect(welcome.or(page.getByTestId("chat-empty"))).toBeVisible({ timeout: BOOT_TIMEOUT });
  if (await welcome.isVisible()) {
    await expect(welcome.getByTestId("school-role").getByRole("radio", { name: who === "teacher" ? "I'm a teacher" : "I'm a student" })).toHaveAttribute("aria-checked", "true");
    await welcome.getByTestId("first-run-continue").click();
  }
  await expect(page.getByTestId("starters")).toHaveAttribute("data-role", who, { timeout: BOOT_TIMEOUT });
}
const assistant = (page: Page) => page.locator('li[data-role="assistant"]');

async function ownPage(browser: Browser, info: TestInfo, watch: (p: Page) => void) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const page = await context.newPage();
  watch(page);
  return page;
}
async function send(page: Page, text: string, timeout = REPLY_TIMEOUT) {
  await box(page).fill(text);
  await page.keyboard.press("Enter");
  await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout });
}
async function attach(page: Page, files: string[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("composer-plus").click();
  await page.getByRole("menuitem", { name: /Attach files/ }).click();
  await (await chooser).setFiles(files.map((f) => ({ name: f, mimeType: "image/jpeg", buffer: readFileSync(join(FIX, f)) })));
  const chips = page.getByTestId("attachments").getByTestId("attachment");
  await expect(chips).toHaveCount(files.length);
  for (const f of files) await expect(chips.filter({ hasText: f })).toHaveAttribute("data-status", "done", { timeout: 60_000 });
}
/** Puts the page's user to sleep; never fails the test (the account fixture / staging reaper are the backstop). */
async function sleepQuietly(page: Page | undefined) {
  if (!page || page.isClosed()) return;
  await sleepInstance(page).catch(() => undefined);
  await page.context().close().catch(() => undefined);
}

test.describe("education live (real agent)", () => {
  test.skip(!LIVE || MOCK, "live deployment only (E2E_BASE_URL)");
  test.describe.configure({ timeout: BOOT_TIMEOUT + AGENT_TIMEOUT * 2 + 120_000 });
  test.beforeEach(({}, info) => { test.skip(info.project.name !== "desktop", "one live run (mobile layout is covered against the mock)"); });

  test("student: /for/students → sign up → flashcards in chat → deck overlay → review a card", async ({ browser, watch }, info) => {
    const page = await ownPage(browser, info, watch);
    try {
      await page.goto("/for/students");
      const cta = page.locator('main a[href*="/signup?for="]').first();
      await expect(cta).toHaveAttribute("href", /\/signup\?for=student$/);
      await cta.click();
      await page.waitForURL(/\/signup\?for=student/);
      await expect(page.getByTestId("signup-role").getByRole("radio", { name: "A student" })).toHaveAttribute("aria-checked", "true");
      await page.getByLabel("Name").fill("Sam Student");
      await page.getByLabel("Email").fill(uniqueEmail("edu-student", info));
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Create my Vixi" }).click();
      await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
      await expect(box(page)).toBeVisible({ timeout: BOOT_TIMEOUT });
      expect((await apiAs<{ role: string }>(page, "GET", "/v1/edu/profile")).body.role).toBe("student");
      await passWelcome(page, "student");
      await expect(page.getByTestId("starters").getByTestId("suggestion").first()).toBeVisible();

      await send(page, "make flashcards on photosynthesis", AGENT_TIMEOUT);
      const card = page.getByTestId("deck-card").last();
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(/\d+ cards?/);
      await card.scrollIntoViewIfNeeded();
      await shot(page, "L7-live", "student-deck-card", info);
      const chatUrl = page.url();

      await card.getByTestId("deck-study-now").click();
      await expect(page).toHaveURL(/[?&]study=deck:[\w-]+/);
      const overlay = page.getByTestId("study-overlay");
      await expect(overlay).toHaveAttribute("data-study", /^deck:/);
      await expect(overlay.getByTestId("review")).toBeVisible();
      await page.keyboard.press("Space");
      await expect(overlay.getByTestId("ratings")).toBeVisible();
      await shot(page, "L7-live", "student-deck-overlay", info);
      await overlay.locator('[data-rating="3"]').click();
      await page.getByTestId("study-overlay-close").click();
      await expect(overlay).toHaveCount(0);
      expect(page.url()).toBe(chatUrl);
    } finally {
      await sleepQuietly(page);
    }
  });

  test("teacher: ?for=teacher sign-up → teacher suggestions", async ({ browser, watch }, info) => {
    const page = await ownPage(browser, info, watch);
    try {
      await page.goto("/signup?for=teacher");
      await expect(page.getByTestId("signup-role").getByRole("radio", { name: "A teacher" })).toHaveAttribute("aria-checked", "true");
      await page.getByLabel("Name").fill("Tara Teacher");
      await page.getByLabel("Email").fill(uniqueEmail("edu-teacher", info));
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Create my Vixi" }).click();
      await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
      await expect(box(page)).toBeVisible({ timeout: BOOT_TIMEOUT });
      expect((await apiAs<{ role: string }>(page, "GET", "/v1/edu/profile")).body.role).toBe("teacher");
      await passWelcome(page, "teacher");
      await expect(page.getByTestId("starters").getByTestId("suggestion").filter({ hasText: "Grade a stack of worksheets" })).toBeVisible();
    } finally {
      await sleepQuietly(page);
    }
  });

  test("teacher (paid plan): attach 2 worksheets → grade with a rubric → batch card → review overlay → CSV", async ({ browser, watch }, info) => {
    test.skip(!ADMIN_PASSWORD, "grading needs Plus or Pro: set E2E_ADMIN_PASSWORD (staging admin, complimentary Pro)");
    const page = await ownPage(browser, info, watch);
    try {
      await page.goto("/signin");
      await page.getByLabel("Email").fill(ADMIN_EMAIL);
      await page.getByLabel("Password").fill(ADMIN_PASSWORD);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: BOOT_TIMEOUT });
      await page.goto("/app");
      await expect(box(page)).toBeVisible({ timeout: BOOT_TIMEOUT });

      await attach(page, ["ava-thompson.jpg", "noah-kim.jpg"]);
      await send(page, [
        "Grade these two students' worksheets (one photo per student, the name is on each page) as a new batch titled",
        '"Live check: Linear Equations". Questions: Q1 (4 pts) Solve 3(x - 4) = 2x + 5, answer x = 17. Q2 (3 pts)',
        "Simplify 2(3a - 5) - (a - 4), answer 5a - 6. Q3 (3 pts) A car travels 150 miles in 2.5 hours, average speed with",
        "units, answer 60 mph. Rubric (deductions): Q1 -2 distribution or sign error, -1 arithmetic slip, -1 no work shown;",
        "Q2 -2 did not distribute the minus sign, -1 like terms combined wrong; Q3 -1 missing or wrong units, -2 wrong operation.",
        "Don't ask me anything first.",
      ].join(" "), AGENT_TIMEOUT * 2);
      const card = page.getByTestId("batch-card").last();
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card.getByTestId("batch-row")).toHaveCount(2, { timeout: 180_000 });
      await expect(card).toContainText("2 of 2 graded", { timeout: 300_000 });
      await expect(card.getByTestId("batch-score").first()).toHaveText(/^\d+(\.\d+)?\/10$/);
      await card.scrollIntoViewIfNeeded();
      await shot(page, "L7-live", "teacher-batch-card", info);
      const batchId = (await card.getAttribute("data-edu-id"))!;
      expect(batchId).toBeTruthy();

      await card.getByTestId("batch-review").click();
      await expect(page).toHaveURL(new RegExp(`[?&]grade=${batchId}`));
      const overlay = page.getByTestId("study-overlay");
      await expect(overlay).toHaveAttribute("data-study", `grade:${batchId}`);
      await expect(overlay.getByTestId("grade-grid")).toBeVisible();
      await overlay.getByTestId("grid-cell").first().click();
      await expect(overlay.getByTestId("grade-panel")).toBeVisible();
      await shot(page, "L7-live", "teacher-grade-overlay", info);
      await page.getByTestId("study-overlay-close").click();
      await expect(overlay).toHaveCount(0);

      const csvResp = page.waitForResponse((r) => r.url().endsWith(`/v1/edu/assignments/${batchId}/grades.csv`));
      const csvDl = page.waitForEvent("download");
      await card.getByTestId("batch-export-csv").click();
      expect((await csvResp).headers()["content-type"]).toMatch(/^text\/csv/);
      const csv = await csvDl;
      expect(csv.suggestedFilename()).toMatch(/grades\.csv$/);
      const rows = readFileSync((await csv.path())!, "utf8").trim().split("\n");
      expect(rows[0]).toMatch(/^student,/);
      expect(rows).toHaveLength(3);
    } finally {
      await sleepQuietly(page);
    }
  });

  test("phone capture: /c/<token> on a phone with a fake camera → photo lands in the composer", async ({ appPage: page, browser, consoleErrors }, info) => {
    await page.getByTestId("composer-plus").click();
    await page.getByTestId("use-phone-camera").click();
    await expect(page.getByTestId("capture-sheet")).toBeVisible();
    const url = (await page.getByTestId("capture-qr").getAttribute("data-qr"))!;
    expect(url).toMatch(/\/c\/[A-Za-z0-9_-]{30,}$/);
    expect(new URL(url).origin).toBe(CAPTURE_ORIGIN); // control APP_ORIGIN serves /c/<token>
    await expect(page.getByTestId("capture-count")).toHaveText(/^0 of \d+ photos$/);

    const ctx = await newContext(browser, { ...devices["Pixel 7"], baseURL: info.project.use.baseURL, permissions: ["camera"] } as Parameters<typeof newContext>[1]);
    try {
      const phone = await ctx.newPage();
      phone.on("pageerror", (e) => consoleErrors.push(`phone pageerror: ${e.message}`));
      const resp = await phone.goto(url);
      expect(resp?.headers()["permissions-policy"]).toContain("camera=(self)");
      await expect(phone.getByTestId("capture-target")).toHaveText(/(your )?chat/i); // live chats are titled "Chat"
      const shutter = phone.getByTestId("shutter");
      await expect(shutter).toBeEnabled({ timeout: 30_000 });
      await phone.waitForTimeout(600); // a detection pass on the fake camera
      await shutter.click();
      await expect(phone.getByTestId("strip-preview")).toContainText("1");
      await phone.getByTestId("capture-next").click();
      await expect(phone.getByTestId("page")).toHaveCount(1);
      await phone.getByTestId("capture-send").click();
      await expect(phone.getByTestId("capture-sent")).toBeVisible({ timeout: 60_000 });
      await shot(phone, "L7-live", "capture-phone-sent", info);
    } finally {
      await ctx.close();
    }

    await expect(page.getByTestId("capture-thumb")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId("capture-thumb").first().locator("img")).toBeVisible();
    await shot(page, "L7-live", "capture-laptop-sheet", info);
    // The phone's "done" may already have closed the sheet and moved the photo into the composer.
    if (await page.getByTestId("capture-done").isVisible().catch(() => false)) await page.getByTestId("capture-done").click();
    await expect(page.getByTestId("capture-sheet")).toBeHidden({ timeout: 30_000 });
    const chips = page.getByTestId("attachments").getByTestId("attachment");
    await expect(chips).toHaveCount(1, { timeout: 30_000 });
    await expect(chips.first()).toHaveAttribute("data-status", "done", { timeout: 30_000 });
  });

  // Study modes are built-in skills now (images/hermes-user/.../skills/education), no composer chip.
  test.skip("Socratic chip: the chat request carries metadata.edu", async ({ appPage: page }) => {
    let body: { message?: string; metadata?: { edu?: { mode?: string } } } | null = null;
    page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/chat/stream")) body = r.postDataJSON(); });
    const chip = page.getByTestId("study-mode");
    await expect(chip).toBeVisible();
    await chip.click();
    await page.getByTestId("study-mode-socratic").click();
    await expect(chip).toContainText("Socratic");
    await send(page, "Help me solve 2x + 3 = 11. Don't give me the answer.");
    // The message shows at once; the stream request follows (a new chat makes its session first).
    await expect.poll(() => body).not.toBeNull();
    expect(body!.metadata?.edu?.mode).toBe("socratic");
  });
});
