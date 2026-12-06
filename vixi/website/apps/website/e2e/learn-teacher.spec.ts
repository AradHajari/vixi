// Vixi AI for Education, teacher tools + student class flow (docs/EDUCATION.md §3.1–3.2, contract §2.2): a teacher
// creates a class and an assignment with a rubric; a new student joins by link and hands in a page; the teacher
// bulk uploads two scans, matches them, grades with Vixi, edits a rubric item (scores change), approves and
// releases; the student reads the feedback and asks for a regrade; the teacher sees it. Screens of every step go to
// evidence/L3-teach (light + dark). Mock-only (grading is the mock's deterministic "model").
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page, TestInfo } from "@playwright/test";
import { worksheetPng } from "../../../packages/mock-api/src/edu.ts";
import { BOOT_TIMEOUT, MOCK, expect, newContext, signUp, test } from "./fixtures";

const EVIDENCE = evidenceDir("L3-teach", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L3-teach"));
const png = (seed: number) => worksheetPng(seed);

interface Run { className: string; code: string; assignmentId: string; studentPage?: Page; teacherPage?: Page; studentName: string }
const runs: Record<string, Run> = {};
const run = (info: TestInfo) => (runs[info.project.name] ??= { className: "", code: "", assignmentId: "", studentName: "Test User" });

/** Screenshot in dark and light mode: evidence/L3-teach/<name>-<project>-<theme>.png */
async function shots(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(EVIDENCE, `${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
}

async function signInAs(browser: Browser, info: TestInfo, email: string, password: string, next: string, watch: (p: Page) => void) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const page = await context.newPage();
  watch(page);
  await page.goto(`/signin?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => u.pathname === next.split("?")[0], { timeout: BOOT_TIMEOUT });
  return page;
}

const toast = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text }).first();

// Skipped: classes are enterprise-only (Arad, 2026-10-17).
test.describe.skip("teacher tools and student class flow", () => {
  test.skip(!MOCK, "grading and LMS are the mock's");
  test.describe.configure({ timeout: 180_000 });

  test("teacher: create class, join code, invite, build assignment with rubric, publish", async ({ browser, watch }, info) => {
    const r = run(info);
    const page = await signInAs(browser, info, "teacher@hermes.test", "teacher-password", "/app/learn/classes", watch);
    r.teacherPage = page;
    await expect(page.getByRole("heading", { name: "Classes" })).toBeVisible();
    await expect(page.getByTestId("class-card").filter({ hasText: "Period 3 Algebra" })).toBeVisible();
    await shots(page, "01-classes", info);

    // Create a class.
    r.className = `Period 5 Geometry ${info.project.name}`;
    await page.getByRole("button", { name: "New class" }).click();
    const dlg = page.getByRole("dialog", { name: "New class" });
    await dlg.getByLabel("Class name").fill(r.className);
    await dlg.getByLabel("Grade level").selectOption("10");
    await dlg.getByLabel("Section").fill("P5");
    await shots(page, "02-create-class", info);
    await dlg.getByRole("button", { name: "Create class" }).click();

    // Lands on Students with the big join code.
    await expect(page.getByRole("heading", { name: r.className })).toBeVisible();
    const code = page.getByTestId("join-code");
    await expect(code).toHaveText(/^[A-HJ-NP-Z2-9]{8}$/);
    r.code = (await code.textContent())!.trim();
    await page.getByRole("button", { name: "Copy code" }).click();
    await expect(toast(page, "Code copied")).toBeVisible();
    await page.getByLabel("Student emails").fill("ana.ruiz@school.test, ben.cho@school.test");
    await page.getByRole("button", { name: "Send invites" }).click();
    await expect(toast(page, "Invited 2 students")).toBeVisible();
    await expect(page.getByTestId("roster").getByRole("row")).toHaveCount(3);
    await shots(page, "03-class-students", info, { fullPage: true });

    // Rotate the code (confirm), then keep the new one.
    await page.getByRole("button", { name: "Get a new code" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "New code" }).click();
    await expect(code).not.toHaveText(r.code);
    r.code = (await code.textContent())!.trim();

    // Settings: policy + LMS connect buttons.
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("radio", { name: "Socratic" }).click();
    await expect(toast(page, "Tutor policy saved")).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect" }).first()).toBeVisible();
    await shots(page, "04-class-settings", info, { fullPage: true });

    // Materials: add a published link.
    await page.getByRole("tab", { name: "Materials" }).click();
    await page.getByLabel("Link").fill("https://example.test/unit5-notes");
    await page.getByLabel("Title").fill("Unit 5 notes");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("link", { name: "Unit 5 notes" })).toBeVisible();
    await shots(page, "05-class-materials", info);

    // New assignment → builder.
    await page.getByRole("tab", { name: "Assignments" }).click();
    await page.getByRole("button", { name: "New assignment" }).first().click();
    await page.getByRole("dialog").getByLabel("Title").fill("Angles worksheet");
    await page.getByRole("dialog").getByRole("button", { name: "Create draft" }).click();
    await page.waitForURL(/\/app\/learn\/assignments\/[^/?]+\?view=build/);
    r.assignmentId = new URL(page.url()).pathname.split("/").pop()!;

    const q1 = page.getByTestId("question-card").nth(0);
    await q1.getByLabel("Prompt").fill("Solve $3x + 5 = 20$. Show your work.");
    await expect(q1.getByTestId("prompt-preview").locator("[data-math]")).toHaveText("3x + 5 = 20");
    await q1.getByLabel("Expected answer").fill("$x = 5$");
    await q1.getByLabel("Topic").fill("Solving equations");
    await q1.getByRole("button", { name: "Deduction", exact: true }).click();
    await q1.getByLabel("Rubric item").fill("Arithmetic error");
    await q1.getByLabel("Points", { exact: true }).last().fill("2");

    await page.getByRole("button", { name: "Add question" }).click();
    const q2 = page.getByTestId("question-card").nth(1);
    await q2.getByLabel("Points").first().fill("6");
    await q2.getByLabel("Prompt").fill("Two angles are supplementary. One is $x^2$ degrees... find $x$ if the other is $\\frac{x}{2}$.");
    await q2.getByLabel("Topic").fill("Angle pairs");
    await q2.getByRole("button", { name: "Credit", exact: true }).click();
    await q2.getByLabel("Rubric item").last().fill("Correct equation set up");
    await q2.getByTestId("rubric-item-row").last().getByLabel("Points").fill("4");
    await q2.getByRole("button", { name: "Credit", exact: true }).click();
    await q2.getByLabel("Rubric item").last().fill("Correct solution");
    await q2.getByTestId("rubric-item-row").last().getByLabel("Points").fill("2");
    await expect(page.getByTestId("builder-total")).toHaveText("11 pts");
    await expect(page.getByTestId("draft-with-tuti")).toHaveAttribute("href", /^\/app\?q=Draft.+&edu=/);
    await shots(page, "06-builder", info, { fullPage: true });

    await page.getByTestId("save-assignment").click();
    await expect(toast(page, "Saved")).toBeVisible();
    await expect(page.getByTestId("save-assignment")).toHaveText("Saved");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await shots(page, "07-publish-dialog", info);
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(toast(page, "published to")).toBeVisible();
    await expect(page.getByText("Published", { exact: true }).first()).toBeVisible();
  });

  test("student: join by link (signed out → sign up → join), hand in a page", async ({ browser, watch }, info) => {
    const r = run(info);
    const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const page = await context.newPage();
    watch(page);
    // Signed out: the link asks to sign in.
    await page.goto(`/join/${r.code}`);
    await expect(page.getByTestId("join-card")).toContainText(r.code);
    await expect(page.getByRole("link", { name: "Sign in to join" })).toHaveAttribute("href", `/signin?next=${encodeURIComponent(`/join/${r.code}`)}`);
    await shots(page, "08-join-signed-out", info);
    // New account, then the same link joins and opens the class.
    await signUp(page, info, "learner");
    await page.goto(`/join/${r.code}`);
    await page.waitForURL(/\/app\/learn\/classes\//, { timeout: BOOT_TIMEOUT });
    await expect(page.getByRole("heading", { name: r.className })).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(page.getByText("Socratic mode")).toBeVisible();
    await expect(page.getByRole("link", { name: "Unit 5 notes" })).toBeVisible();
    await shots(page, "09-student-class", info, { fullPage: true });

    // The join dialog also works with a typed code (already a member: lands on the same class).
    await page.goto("/app/learn/classes");
    await page.getByRole("button", { name: "Join a class" }).click();
    await page.getByLabel("Class code").fill(r.code.toLowerCase());
    await shots(page, "10-join-dialog", info);
    await page.getByRole("dialog").getByRole("button", { name: "Join" }).click();
    await expect(page.getByRole("heading", { name: r.className })).toBeVisible();

    await page.getByTestId("student-assignment-row").filter({ hasText: "Angles worksheet" }).click();
    await expect(page.getByRole("heading", { name: "Angles worksheet" })).toBeVisible();
    await page.getByTestId("submit-files").setInputFiles([{ name: "page1.png", mimeType: "image/png", buffer: png(71) }, { name: "page2.png", mimeType: "image/png", buffer: png(72) }]);
    await expect(page.getByTestId("hand-in-page")).toHaveCount(2);
    // Page 1 → Q1 (chip), page 2 → Q2 (tap page, then the question).
    await page.getByTestId("hand-in-page").nth(0).getByRole("button", { name: "Q1" }).click();
    await page.getByTestId("hand-in-page").nth(1).getByRole("button", { name: /Page 2/ }).click();
    await page.getByTestId("question-drop").filter({ hasText: "Q2" }).click();
    await expect(page.getByTestId("question-drop").filter({ hasText: "Q2" })).toContainText("p.2");
    await expect(page.getByTestId("question-drop").filter({ hasText: "Q1" })).toContainText("p.1");
    await shots(page, "11-student-hand-in", info, { fullPage: true });
    await page.getByTestId("hand-in").click();
    await expect(toast(page, "Handed in")).toBeVisible();
    await expect(page.getByText(/Handed in (just now|\d+ min ago)/)).toBeVisible();
    r.studentPage = page;
  });

  test("teacher: bulk upload + match, grade with Vixi, rubric edit re-scores, approve, release", async ({ browser, watch }, info) => {
    const r = run(info);
    const page = r.teacherPage ?? await signInAs(browser, info, "teacher@hermes.test", "teacher-password", "/app/learn/classes", watch);
    await page.goto(`/app/learn/assignments/${r.assignmentId}?view=submissions`);
    await expect(page.getByTestId("submissions-table")).toContainText("Test User");

    // Bulk: two scans, one named after an invited student, one to match by hand.
    await page.getByTestId("bulk-upload").click();
    await page.getByTestId("bulk-files").setInputFiles([{ name: "ana.ruiz.png", mimeType: "image/png", buffer: png(81) }, { name: "scan-002.png", mimeType: "image/png", buffer: png(82) }]);
    await expect(page.getByTestId("bulk-file-list").getByRole("listitem")).toHaveCount(2);
    await page.getByRole("radio", { name: "File name" }).click();
    await shots(page, "12-bulk-upload", info);
    await page.getByTestId("bulk-match").click();
    const rows = page.getByTestId("bulk-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByTestId("bulk-student")).toHaveValue(/.+/);
    await expect(rows.nth(1).getByTestId("bulk-student")).toHaveValue("");
    await expect(page.getByText("1 unmatched")).toBeVisible();
    await rows.nth(1).getByTestId("bulk-student").selectOption({ label: "ben.cho" });
    await expect(page.getByText("2 matched")).toBeVisible();
    await shots(page, "13-bulk-match", info);
    await page.getByTestId("bulk-confirm").click();
    await expect(toast(page, "2 submissions added")).toBeVisible();
    await expect(page.getByTestId("submissions-table").getByRole("row")).toHaveCount(4);
    await shots(page, "14-submissions", info, { fullPage: true });

    // Grade with Vixi: live progress, then every cell has a draft.
    await page.getByRole("tab", { name: "Grade", exact: true }).click();
    await page.getByTestId("grade-with-tuti").click();
    const job = page.getByTestId("grading-job");
    await expect(job).toBeVisible();
    await expect(job).toContainText(/of 6/);
    await shots(page, "15-grading-progress", info);
    await expect(job).toHaveAttribute("data-status", "done", { timeout: 20_000 });
    const cells = page.getByTestId("grid-cell");
    await expect(cells).toHaveCount(6);
    await expect(page.locator('[data-testid="grid-cell"][data-tone="ai"]')).toHaveCount(6);
    await shots(page, "16-grade-grid", info, { fullPage: true });

    // Grade by question: Q2 (credit rubric). Editing "Correct equation set up" 4 → 3 re-scores everyone who has it.
    await cells.nth(1).click();
    const panel = page.getByTestId("grade-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("page-view").first().locator("img")).toHaveAttribute("src", /^blob:/);
    await expect(page.getByTestId("pin").first()).toBeVisible();
    await page.getByTestId("pin").first().click();
    await expect(page.getByTestId("pin").first()).toHaveAttribute("aria-pressed", "true");
    await shots(page, "17-grade-by-question", info, { fullPage: true });
    const before = Number((await page.getByTestId("question-score").textContent())!.split("/")[0]);
    await panel.getByRole("button", { name: "Edit Correct equation set up" }).click();
    await page.getByTestId("item-editor").getByLabel("Points").fill("3");
    await page.getByTestId("item-editor").getByRole("button", { name: "Save for everyone" }).click();
    await expect(toast(page, /Re-scored \d+ submission/)).toBeVisible();
    await expect(page.getByTestId("question-score")).toHaveText(new RegExp(`^${before - 1} / 6`));
    await shots(page, "18-rubric-edit-rescored", info);

    // Keyboard: 2 toggles "Correct solution", A approves and moves on.
    if (info.project.name === "desktop") {
      const s1 = await page.getByTestId("question-score").textContent();
      await page.keyboard.press("2");
      await expect(page.getByTestId("question-score")).not.toHaveText(s1!);
      await page.keyboard.press("2");
      await expect(page.getByTestId("question-score")).toHaveText(s1!);
      const who = await page.getByTestId("student-pick").inputValue();
      await page.keyboard.press("a");
      await expect(page.getByTestId("student-pick")).not.toHaveValue(who);
    }
    // Approve every remaining draft on both questions.
    await page.getByTestId("approve-all").click();
    await expect(toast(page, /Approved \d+ grades? on Q2|No Vixi drafts left/)).toBeVisible();
    await page.getByRole("tab", { name: /^Q1/ }).click();
    await page.getByTestId("approve-all").click();
    await expect(toast(page, /Approved \d+ grades? on Q1/)).toBeVisible();
    await expect(page.getByTestId("review-progress")).toHaveText("6 of 6 grades reviewed");

    // Release everyone reviewed.
    await page.getByRole("radio", { name: "Grid" }).click();
    await expect(page.locator('[data-testid="grid-cell"][data-tone="reviewed"]')).toHaveCount(6);
    await page.getByTestId("release").click();
    await shots(page, "19-release-dialog", info);
    await page.getByTestId("release-confirm").click();
    await expect(toast(page, "Released to 3 students")).toBeVisible();
    await expect(page.getByTestId("grid-row").filter({ hasText: "Test User" })).toContainText("Released");
  });

  test("student: released feedback with pins, request a regrade", async ({ browser, watch }, info) => {
    const r = run(info);
    let page = r.studentPage;
    if (!page) {
      // A fresh run of just this test: use the seeded student and their released worksheet.
      page = await signInAs(browser, info, "student@hermes.test", "student-password", "/app/learn/classes", watch);
    }
    await page.goto(`/app/learn/assignments/${r.assignmentId}`);
    await expect(page.getByTestId("feedback-total")).toBeVisible();
    await expect(page.getByTestId("question-feedback")).toHaveCount(2);
    await expect(page.getByTestId("question-feedback").nth(1)).toContainText("Correct equation set up");
    await shots(page, "20-student-feedback", info, { fullPage: true });
    await page.getByTestId("question-feedback").nth(0).getByTestId("request-regrade").click();
    await page.getByRole("dialog").getByLabel("Message").fill("I boxed x = 5 at the bottom of the page, please check again.");
    await shots(page, "21-regrade-request", info);
    await page.getByTestId("regrade-send").click();
    await expect(toast(page, "Sent to your teacher")).toBeVisible();
    await expect(page.getByText("Regrade requested")).toBeVisible();
    await page.getByRole("link", { name: r.className }).click();
    await expect(page.getByTestId("student-assignment-row").filter({ hasText: "Angles worksheet" })).toContainText(/Graded · \d/);
    await page.context().close();
  });

  test("teacher: sees the regrade request; insights for Period 3", async ({ browser, watch }, info) => {
    const r = run(info);
    const page = r.teacherPage ?? await signInAs(browser, info, "teacher@hermes.test", "teacher-password", "/app/learn/classes", watch);
    await page.goto(`/app/learn/assignments/${r.assignmentId}?view=regrades`);
    const req = page.getByTestId("regrade-request").first();
    await expect(req).toContainText("I boxed x = 5");
    await expect(req).toContainText("Q1");
    await shots(page, "22-regrade-inbox", info);
    await req.getByRole("button", { name: "Second look by Vixi" }).click();
    await expect(req.getByText(/Vixi’s second look/)).toBeVisible();
    await req.getByLabel(/Reply to/).fill("Checked: your boxed answer is right. Updated.");
    await req.getByRole("button", { name: "Resolve" }).click();
    await expect(req).toContainText("Resolved");

    // Class page shows the class-level inbox summary; insights on the seeded class.
    await page.goto("/app/learn/classes");
    await page.getByTestId("class-card").filter({ hasText: "Period 3 Algebra" }).click();
    await expect(page.getByRole("heading", { name: "Period 3 Algebra" })).toBeVisible();
    await shots(page, "23-class-assignments", info, { fullPage: true });
    await page.getByRole("tab", { name: "Insights" }).click();
    await expect(page.getByTestId("question-chart")).toBeVisible();
    await expect(page.getByTestId("rubric-hits")).toBeVisible();
    await shots(page, "24-insights", info, { fullPage: true });
    await page.getByTestId("make-practice").click();
    await shots(page, "25-practice-dialog", info);
    await page.getByTestId("practice-go").click();
    await expect(toast(page, /Vixi is making a practice quiz/)).toBeVisible();

    // Seeded assignment: grid with mixed states.
    await page.getByRole("tab", { name: "Assignments" }).click();
    await page.getByTestId("assignment-row").filter({ hasText: "Linear Equations Worksheet" }).click();
    await expect(page.getByTestId("grade-grid")).toBeVisible();
    await shots(page, "26-seeded-grid", info, { fullPage: true });
    await page.context().close();
  });
});
