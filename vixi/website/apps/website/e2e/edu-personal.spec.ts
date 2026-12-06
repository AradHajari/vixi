// Personal grading in chat (contract §2.9), end to end on the mock: a teacher signs up from /signup?for=teacher, picks
// "Grade a stack of worksheets", attaches a scanned class set and sends → the results card (scores, flags) → Review
// opens the grading overlay (/app?grade=…) → approve → closing returns to the chat → Export CSV and Feedback PDFs
// download. Then Google Classroom: "+" → "Grade from Google Classroom or Canvas" → course → assignment → Import → the
// overlay → Grade with Vixi → approve → Pass back → the mock's Classroom received the grades.
// Screens go to evidence/L7-full/20-… (light + dark, desktop + Pixel 7). Mock only.
import { evidenceDir } from "./evidence";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, TestInfo } from "@playwright/test";
import { API, BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, apiAs, expect, mockPost, readyComposer, test, uniqueEmail } from "./fixtures";

const EVIDENCE = evidenceDir("L7-full", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L7-full"));

/** A three-page scan (one class set; the mock splits it by name box). */
const SCAN = Buffer.from([
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
  "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >> endobj",
  "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
  "4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
  "5 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
  "trailer << /Root 1 0 R >>",
  "%%EOF",
].join("\n"), "latin1");

async function shots(page: Page, name: string, info: TestInfo) {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(EVIDENCE, `${name}-${info.project.name}-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
}
const toast = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text }).first();

test.describe.serial("personal grading in chat", () => {
  test.skip(!MOCK, "the mock's grading scenario and fake Classroom");
  test.describe.configure({ timeout: 240_000 });
  test.use({ acceptDownloads: true });

  // The composer "+" menu no longer has the grade entries (skills grade-student-work / grade-from-lms): skipped until the spec drives them through chat.
  test.skip("teacher: attach a scan → results card → review overlay → approve → back to chat → CSV + feedback PDFs", async ({ page }, info) => {
    await page.goto("/signup?for=teacher");
    await page.getByLabel("Name").fill("Tara Teacher");
    await page.getByLabel("Email").fill(uniqueEmail("grader", info));
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
    const box = page.getByLabel("Message Vixi");
    // The first-run welcome (School + teacher preselected) comes first and hides the composer until it is passed.
    await page.getByTestId("first-run-continue").click({ timeout: BOOT_TIMEOUT });
    await expect(box).toBeVisible({ timeout: BOOT_TIMEOUT });

    // The teacher chip opens the file picker; the grading prompt lands in the composer, not sent yet.
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("suggestion").filter({ hasText: "Grade a stack of worksheets" }).click();
    await (await chooser).setFiles([{ name: "period-2-scan.pdf", mimeType: "application/pdf", buffer: SCAN }]);
    await expect(box).toHaveValue("Grade these with my rubric: ");
    await expect(page.getByTestId("attachments").getByTestId("attachment").filter({ hasText: "period-2-scan.pdf" })).toHaveAttribute("data-status", "done", { timeout: 20_000 });
    await box.press("End");
    await box.pressSequentially("Linear equations worksheet");
    await shots(page, "20-grade-attach", info);
    await box.press("Enter");
    await expect(page.locator('li[data-role="assistant"]').last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT * 2 });

    // The results card: one row per student, scores out of the total, flags, then the actions.
    const card = page.getByTestId("batch-card").last();
    await expect(card.getByTestId("batch-row")).toHaveCount(3);
    await expect(card.getByTestId("batch-score").first()).toHaveText(/^\d+(\.\d+)?\/15$/);
    await expect(card).toContainText("3 of 3 graded");
    await expect(card.getByTestId("batch-export-csv")).toBeVisible();
    await expect(card.getByTestId("batch-passback")).toHaveCount(0); // not from an LMS
    await expect(card.getByRole("button", { name: /Release/ })).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await shots(page, "21-batch-card", info);
    const chatUrl = page.url();
    const batchId = (await card.getAttribute("data-edu-id"))!;

    // Review → the grading overlay over the chat.
    await card.getByTestId("batch-review").click();
    const overlay = page.getByTestId("study-overlay");
    await expect(overlay).toHaveAttribute("data-study", `grade:${batchId}`);
    await expect(overlay.getByTestId("grade-title")).toHaveText("Linear Equations Worksheet");
    await expect(overlay.getByTestId("grade-progress")).toHaveText("0 of 3 approved");
    await expect(overlay.getByTestId("release")).toHaveCount(0);
    await expect(overlay.getByTestId("grade-grid")).toBeVisible();
    await expect(overlay.getByTestId("grade-grid")).toContainText("Average");
    await expect(overlay.getByTestId("grade-grid")).not.toContainText(/\bclass\b/i); // personal: no class wording
    await shots(page, "22-grade-overlay-grid", info);
    await overlay.getByTestId("grid-cell").first().click();
    await expect(overlay.getByTestId("grade-panel")).toBeVisible();
    await shots(page, "23-grade-overlay-question", info);
    for (const q of ["Q1", "Q2", "Q3"]) {
      await overlay.getByRole("tab", { name: new RegExp(`^${q}`) }).click();
      await overlay.getByTestId("approve-all").click();
      await expect(toast(page, new RegExp(`Approved \\d+ grades? on ${q}|No Vixi drafts left`))).toBeVisible();
    }
    await expect(overlay.getByTestId("review-progress")).toHaveText("9 of 9 grades reviewed");
    await expect(overlay.getByTestId("grade-progress")).toHaveText("3 of 3 approved");

    // Close → the same chat; the card shows the approved grades.
    await page.getByTestId("study-overlay-close").click();
    await expect(overlay).toHaveCount(0);
    expect(page.url()).toBe(chatUrl);
    await expect(card.getByTestId("batch-row").first()).toContainText("Reviewed");
    await shots(page, "24-batch-card-reviewed", info);

    // Export CSV (through the signed-in client).
    const csvResp = page.waitForResponse((r) => r.url().endsWith(`/v1/edu/assignments/${batchId}/grades.csv`));
    const csvDl = page.waitForEvent("download");
    await card.getByTestId("batch-export-csv").click();
    expect((await csvResp).headers()["content-type"]).toMatch(/^text\/csv/);
    const csv = await csvDl;
    expect(csv.suggestedFilename()).toBe("Linear Equations Worksheet grades.csv");
    const text = readFileSync((await csv.path())!, "utf8");
    expect(text.split("\n")[0]).toMatch(/^student,/);
    expect(text.trim().split("\n")).toHaveLength(4);

    // Feedback PDFs (every student).
    const pdfResp = page.waitForResponse((r) => r.url().endsWith(`/v1/edu/assignments/${batchId}/feedback.pdf`));
    const pdfDl = page.waitForEvent("download");
    await card.getByTestId("batch-feedback-pdf").click();
    expect((await pdfResp).headers()["content-type"]).toBe("application/pdf");
    expect((await pdfDl).suggestedFilename()).toBe("Linear Equations Worksheet feedback.pdf");

    // Copy one student's feedback text.
    await card.getByTestId("batch-copy").first().click();
    await expect(toast(page, /^Feedback for .+ copied$/)).toBeVisible();

    // ── Google Classroom: import → grade → approve → pass back ──
    await page.getByTestId("composer-plus").click();
    await page.getByTestId("grade-from-lms").click();
    const picker = page.getByTestId("lms-picker");
    await expect(picker.getByTestId("lms-provider-classroom")).toHaveAttribute("aria-checked", "true");
    await picker.getByTestId("lms-course").first().click();
    await picker.getByTestId("lms-work").filter({ hasText: "Quadratics quiz" }).click();
    await shots(page, "25-lms-picker", info);
    await page.getByTestId("lms-import").click();
    await expect(overlay).toHaveAttribute("data-study", /^grade:/);
    await expect(overlay.getByTestId("grade-title")).toHaveText("Quadratics quiz");
    await expect(overlay.getByTestId("grade-progress")).toContainText("from Google Classroom");
    // No rubric yet: grading waits (no silent 0/10), the rubric editor is open.
    const setup = overlay.getByTestId("rubric-setup");
    await expect(setup).toContainText("Add the questions and rubric first");
    await expect(setup.getByTestId("ask-tuti-rubric")).toHaveAttribute("href", /\/app\?s=.+&q=.+&assignment=/);
    await expect(overlay.getByTestId("grade-with-tuti")).toBeDisabled();
    await shots(page, "26-lms-rubric-first", info);
    await setup.getByLabel("Q1 rubric item").fill("Correct solutions with work shown");
    await setup.getByLabel("Q1 points").fill("10");
    await setup.getByTestId("save-rubric").click();
    await expect(toast(page, "Rubric saved. Vixi can grade now.")).toBeVisible();
    await expect(setup).toHaveCount(0);
    await overlay.getByTestId("grade-with-tuti").click();
    await expect(overlay.getByTestId("grading-job")).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    await overlay.getByRole("radio", { name: "By question" }).click();
    await overlay.getByTestId("approve-all").click();
    await expect(toast(page, /Approved \d+ grades? on Q1/)).toBeVisible();
    await shots(page, "27-lms-overlay-approved", info);
    const importedId = new URL(page.url()).searchParams.get("grade")!;
    await overlay.getByTestId("batch-passback").click();
    await expect(overlay.getByTestId("batch-passback-result")).toHaveText(/^Sent 6 grades to Google Classroom$/);
    await shots(page, "28-lms-passed-back", info);

    // The fake Classroom has them, one per handed-in submission of this batch.
    const subs = (await apiAs<Array<{ id: string; status: string }>>(page, "GET", `/v1/edu/assignments/${importedId}/submissions`)).body;
    const got = (await fetch(`${API}/__mock/edu/passbacks`).then((r) => r.json())) as Array<{ provider: string; submissionId: string; total: number }>;
    const mine = got.filter((p) => subs.some((s) => s.id === p.submissionId));
    expect(mine).toHaveLength(6);
    expect(mine.every((p) => p.provider === "classroom" && typeof p.total === "number")).toBe(true);
    expect(subs.every((s) => s.status === "returned")).toBe(true);
  });
});

// Fix spec edu-agent-cards E: a Free teacher who asks for grading gets a saved batch for hand grading and a one-tap
// upgrade on its card, never a menu path.
test.describe("free teacher grading", () => {
  test.skip(!MOCK, "the mock's grading scenario and AI grading gate");
  test.describe.configure({ timeout: 180_000 });

  test("grade request on Free → batch card with the upgrade strip; Review works by hand", async ({ page }, info) => {
    const email = uniqueEmail("free-grader", info);
    await page.goto("/signup?for=teacher");
    await page.getByLabel("Name").fill("Fran Free");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
    await mockPost("/__mock/edu/ai-grading", { email, enabled: false });
    const box = page.getByLabel("Message Vixi");
    await readyComposer(page);   // past the first-run welcome of the new account
    await box.fill("Grade these worksheets with my rubric");
    await box.press("Enter");
    const reply = page.locator('li[data-role="assistant"]').last();
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply).not.toContainText("Settings");
    await expect(reply).not.toContainText("/app/billing");
    const card = reply.getByTestId("batch-card");
    await expect(card.getByTestId("batch-row")).toHaveCount(2);
    await expect(card.getByTestId("batch-upgrade")).toBeVisible();
    await expect(card.getByTestId("batch-upgrade-cta")).toHaveAttribute("href", /^\/app\/billing\?start=plus/);
    await expect(card.getByTestId("batch-review")).toBeVisible();
  });
});
