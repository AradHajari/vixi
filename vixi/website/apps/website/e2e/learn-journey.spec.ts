// Vixi AI for Education, the whole loop across roles (L3 integration of edu-web + edu-teach): a teacher creates a
// class from Learn home and builds an assignment with a rubric, then publishes it; a new student joins with the code
// from Learn home and hands in two pages with the phone camera (laptop QR sheet + a phone context with Chrome's fake
// camera); the teacher grades with Vixi (the mock's deterministic grader), edits a rubric item, approves and
// releases; the student reads the feedback with page pins and asks for a regrade. The student also makes flashcards
// in the chat and reviews them from Learn home. Screens go to evidence/L3-wire (light + dark). Mock-only.
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devices, type Browser, type Page, type TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, apiAs, expect, newContext, signUp, test } from "./fixtures";

const EVIDENCE = evidenceDir("L3-wire", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L3-wire"));
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

/** evidence/L3-wire/<name>-<project>-<theme>.png in both themes. */
async function shots(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(EVIDENCE, `${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
}

const toast = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text }).first();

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

// Skipped: classes are enterprise-only (Arad, 2026-10-17). Kept for the enterprise edition; the personal study flow
// (chat cards + study overlays) is covered by learn.spec.ts, chat-edu.spec.ts and edu-onboarding.spec.ts.
test.describe.skip("learn journey: teacher ↔ student", () => {
  test.skip(!MOCK, "grading, capture and chat scenarios are the mock's");
  test.describe.configure({ timeout: 300_000 });

  test("class → assignment → join → phone hand-in → Vixi grading → release → feedback → regrade; flashcards", async ({ browser, watch, consoleErrors }, info) => {
    const className = `Period 2 Physics ${info.project.name} ${Date.now().toString(36)}`;

    // ── Teacher: Learn home → New class ──
    const teacher = await signInAs(browser, info, "teacher@hermes.test", "teacher-password", "/app/learn", watch);
    const classes = teacher.getByTestId("home-classes");
    await expect(classes.getByTestId("home-class").filter({ hasText: "Period 3 Algebra" })).toBeVisible({ timeout: BOOT_TIMEOUT });
    await shots(teacher, "01-teacher-home", info, { fullPage: true });
    await classes.getByTestId("home-new-class").click();
    const dlg = teacher.getByRole("dialog", { name: "New class" });
    await dlg.getByLabel("Class name").fill(className);
    await dlg.getByRole("button", { name: "Create class" }).click();
    await expect(teacher.getByRole("heading", { name: className })).toBeVisible();
    await expect(teacher.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Learn" })).toBeVisible();
    const classId = new URL(teacher.url()).pathname.split("/").pop()!;
    const code = (await teacher.getByTestId("join-code").textContent())!.trim();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    await shots(teacher, "02-teacher-class", info);

    // Assignment with a rubric via the builder; "Draft with Vixi" hands off to the chat with edu metadata.
    await teacher.getByRole("tab", { name: "Assignments" }).click();
    await teacher.getByRole("button", { name: "New assignment" }).first().click();
    await teacher.getByRole("dialog").getByLabel("Title").fill("Forces worksheet");
    await teacher.getByRole("dialog").getByRole("button", { name: "Create draft" }).click();
    await teacher.waitForURL(/\/app\/learn\/assignments\/[^/?]+\?view=build/);
    const assignmentId = new URL(teacher.url()).pathname.split("/").pop()!;
    const q1 = teacher.getByTestId("question-card").nth(0);
    await q1.getByLabel("Prompt").fill("A $2\\,kg$ cart accelerates at $3\\,m/s^2$. Find the net force.");
    await q1.getByLabel("Expected answer").fill("$F = 6\\,N$");
    await q1.getByLabel("Topic").fill("Newton's second law");
    await q1.getByRole("button", { name: "Deduction", exact: true }).click();
    await q1.getByLabel("Rubric item").fill("Missing units");
    await q1.getByLabel("Points", { exact: true }).last().fill("1");
    await teacher.getByRole("button", { name: "Add question" }).click();
    const q2 = teacher.getByTestId("question-card").nth(1);
    await q2.getByLabel("Points").first().fill("6");
    await q2.getByLabel("Prompt").fill("Draw the free-body diagram of a book resting on a table and explain why it doesn't move.");
    await q2.getByLabel("Topic").fill("Free-body diagrams");
    await q2.getByRole("button", { name: "Credit", exact: true }).click();
    await q2.getByLabel("Rubric item").last().fill("Both forces drawn");
    await q2.getByTestId("rubric-item-row").last().getByLabel("Points").fill("4");
    await q2.getByRole("button", { name: "Credit", exact: true }).click();
    await q2.getByLabel("Rubric item").last().fill("Balanced forces explained");
    await q2.getByTestId("rubric-item-row").last().getByLabel("Points").fill("2");
    const draft = teacher.getByTestId("draft-with-tuti");
    const href = (await draft.getAttribute("href"))!;
    const edu = JSON.parse(new URL(href, "http://x").searchParams.get("edu")!);
    expect(edu).toMatchObject({ assignmentId });
    await shots(teacher, "03-builder", info, { fullPage: true });
    await teacher.getByTestId("save-assignment").click();
    await expect(toast(teacher, "Saved")).toBeVisible();
    await teacher.getByRole("button", { name: "Publish", exact: true }).click();
    await teacher.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(toast(teacher, "published to")).toBeVisible();

    // The hand-off lands in the composer, prefilled and not sent.
    const tutiTab = await teacher.context().newPage();
    watch(tutiTab);
    await tutiTab.goto(href);
    const composer = tutiTab.getByLabel("Message Vixi AI");
    await expect(composer).toHaveValue(/^Draft .*Forces worksheet/, { timeout: BOOT_TIMEOUT });
    await expect(tutiTab.locator('li[data-role="user"]')).toHaveCount(0);
    await shots(tutiTab, "04-draft-with-tuti", info);
    await tutiTab.close();

    // ── Student: sign up → Learn home → Join a class ──
    const sctx = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const student = await sctx.newPage();
    watch(student);
    await signUp(student, info, "journey");
    await student.goto("/app/learn");
    await expect(student.getByTestId("home-classes")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await student.getByTestId("home-classes").getByRole("button", { name: "Join a class" }).click();
    await student.getByLabel("Class code").fill(code.toLowerCase());
    await student.getByRole("dialog").getByRole("button", { name: "Join" }).click();
    await expect(student.getByRole("heading", { name: className })).toBeVisible();
    await student.goto("/app/learn");
    await expect(student.getByTestId("home-class").filter({ hasText: className })).toBeVisible();
    const due = student.getByTestId("assignments-due");
    await expect(due).toContainText("Forces worksheet");
    await expect(due).toContainText("To do");
    await shots(student, "05-student-home-joined", info, { fullPage: true });
    await due.getByText("Forces worksheet").click();
    await expect(student.getByRole("heading", { name: "Forces worksheet" })).toBeVisible();

    // Hand in with the phone camera: QR sheet on the laptop, a phone with a fake camera.
    await student.getByTestId("capture-open").click();
    const qr = student.getByTestId("capture-qr");
    await expect(qr).toBeVisible();
    const url = (await qr.getAttribute("data-qr"))!;
    expect(url).toMatch(/\/c\/[A-Za-z0-9_-]{30,}$/);
    await shots(student, "06-hand-in-qr", info);
    const pctx = await browser.newContext({ ...devices["Pixel 7"], permissions: ["camera"] });
    const phone = await pctx.newPage();
    phone.on("pageerror", (e) => consoleErrors.push(`phone pageerror: ${e.message}`));
    await phone.goto(url);
    await expect(phone.getByTestId("capture-target")).toContainText(/Forces worksheet|assignment|work/i);
    const shutter = phone.getByTestId("shutter");
    await expect(shutter).toBeEnabled({ timeout: 15_000 });
    await phone.waitForTimeout(600);
    await shutter.click();
    await expect(phone.getByTestId("strip-preview")).toContainText("1");
    await expect(shutter).toBeEnabled();
    await shutter.click();
    await expect(phone.getByTestId("strip-preview")).toContainText("2");
    await phone.getByTestId("capture-next").click();
    await expect(phone.getByTestId("page")).toHaveCount(2);
    await shots(phone, "07-phone-pages", info);
    await phone.getByTestId("capture-send").click();
    await expect(phone.getByTestId("capture-sent")).toBeVisible({ timeout: 15_000 });
    // The sheet finishes by itself once the phone sends; both photos become hand-in pages.
    await expect(student.getByTestId("capture-sheet")).toBeHidden({ timeout: 20_000 });
    await expect(student.getByTestId("hand-in-page")).toHaveCount(2);
    await pctx.close();
    await student.getByTestId("hand-in-page").nth(0).getByRole("button", { name: "Q1" }).click();
    await student.getByTestId("hand-in-page").nth(1).getByRole("button", { name: "Q2" }).click();
    await shots(student, "08-hand-in-pages", info, { fullPage: true });
    await student.getByTestId("hand-in").click();
    await expect(toast(student, "Handed in")).toBeVisible();

    // ── Student: flashcards in the chat, reviewed from Learn home ──
    await student.goto("/app");
    const box = student.getByLabel("Message Vixi AI");
    await expect(box).toBeVisible({ timeout: BOOT_TIMEOUT });
    await box.fill("make me flashcards on photosynthesis");
    await student.keyboard.press("Enter");
    await expect(student.locator('li[data-role="assistant"]').last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(student.getByTestId("deck-card").last()).toContainText("12 cards");
    await shots(student, "09-chat-flashcards", info);
    await student.goto("/app/learn");
    await expect(student.getByTestId("due-count")).toHaveText("12", { timeout: BOOT_TIMEOUT });
    await expect(student.getByTestId("assignments-due")).toContainText("Submitted");
    await shots(student, "10-student-home-due", info, { fullPage: true });
    await student.getByTestId("review-due").click();
    await expect(student.getByTestId("review")).toBeVisible();
    await student.getByTestId("flip-card").click();
    await expect(student.getByTestId("ratings")).toBeVisible();
    await shots(student, "11-review", info);
    const count = student.getByTestId("review-count");
    const before = await count.innerText();
    await student.locator('[data-rating="3"]').click();
    await expect(count).not.toHaveText(before);

    // ── Teacher: grade with Vixi, edit a rubric item, approve, release ──
    await teacher.goto(`/app/learn/assignments/${assignmentId}?view=submissions`);
    await expect(teacher.getByTestId("submissions-table")).toContainText("Test User");
    await teacher.getByRole("tab", { name: "Grade", exact: true }).click();
    await teacher.getByTestId("grade-with-tuti").click();
    const job = teacher.getByTestId("grading-job");
    await expect(job).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(teacher.locator('[data-testid="grid-cell"][data-tone="ai"]')).toHaveCount(2);
    await shots(teacher, "12-grade-grid", info, { fullPage: true });
    await teacher.getByTestId("grid-cell").nth(1).click();
    const panel = teacher.getByTestId("grade-panel");
    await expect(panel).toBeVisible();
    await expect(teacher.getByTestId("page-view").first().locator("img")).toHaveAttribute("src", /^blob:/);
    await panel.getByRole("button", { name: "Edit Both forces drawn" }).click();
    await teacher.getByTestId("item-editor").getByLabel("Points").fill("3");
    await teacher.getByTestId("item-editor").getByRole("button", { name: "Save for everyone" }).click();
    await expect(toast(teacher, /Re-scored \d+ submission/)).toBeVisible();
    await shots(teacher, "13-rubric-edit", info, { fullPage: true });
    // The edit only re-scores when the item applied; either way the score is still well-formed.
    await expect(teacher.getByTestId("question-score")).toHaveText(/^\d+(\.\d+)? \/ 6/);
    await teacher.getByTestId("approve-all").click();
    await expect(toast(teacher, /Approved \d+ grades? on Q2|No Vixi drafts left/)).toBeVisible();
    await teacher.getByRole("tab", { name: /^Q1/ }).click();
    await teacher.getByTestId("approve-all").click();
    await expect(toast(teacher, /Approved \d+ grades? on Q1|No Vixi drafts left/)).toBeVisible();
    await expect(teacher.getByTestId("review-progress")).toHaveText("2 of 2 grades reviewed");
    await teacher.getByRole("radio", { name: "Grid" }).click();
    await teacher.getByTestId("release").click();
    await teacher.getByTestId("release-confirm").click();
    await expect(toast(teacher, "Released to 1 student")).toBeVisible();
    await shots(teacher, "14-released", info, { fullPage: true });

    // ── Student: feedback with pins → regrade ──
    await student.goto("/app/learn");
    await expect(student.getByTestId("assignments-due")).toContainText("Feedback ready");
    await student.getByTestId("assignments-due").getByText("Forces worksheet").click();
    await expect(student.getByTestId("feedback-total")).toBeVisible();
    await expect(student.getByTestId("question-feedback")).toHaveCount(2);
    await expect(student.getByTestId("pin").first()).toBeVisible();
    await student.getByTestId("pin").first().click();
    await shots(student, "15-student-feedback", info, { fullPage: true });
    await student.getByTestId("question-feedback").nth(1).getByTestId("request-regrade").click();
    await student.getByRole("dialog").getByLabel("Message").fill("Both forces are on my diagram, the normal force is drawn in pencil.");
    await student.getByTestId("regrade-send").click();
    await expect(toast(student, "Sent to your teacher")).toBeVisible();
    await expect(student.getByText("Regrade requested")).toBeVisible();

    // The teacher's inbox has it.
    await teacher.goto(`/app/learn/assignments/${assignmentId}?view=regrades`);
    await expect(teacher.getByTestId("regrade-request").first()).toContainText("normal force");
    await shots(teacher, "16-regrade-inbox", info);

    // ── Quiz assignment: the teacher previews in the quiz player; the student takes it in assignment mode ──
    const qs = [{ id: "f1", kind: "numeric", prompt_md: "Net force on a $2\\,kg$ cart at $3\\,m/s^2$ (N)?", answer: 6, points: 2 }, { id: "f2", kind: "numeric", prompt_md: "Weight of a $1\\,kg$ mass with $g = 10$ (N)?", answer: 10, points: 2 }];
    const quiz = await apiAs<{ id: string }>(teacher, "POST", "/v1/edu/quizzes", { title: "Forces check", classId, mode: "test", questions: qs });
    expect(quiz.status).toBe(201);
    const qa = await apiAs<{ id: string }>(teacher, "POST", `/v1/edu/classes/${classId}/assignments`, { title: "Forces check", kind: "quiz", quizId: quiz.body.id, questions: qs.map((x, i) => ({ id: x.id, label: String(i + 1), prompt_md: x.prompt_md, points: x.points })) });
    expect((await apiAs(teacher, "POST", `/v1/edu/assignments/${qa.body.id}/publish`, {})).status).toBe(200);
    await teacher.goto(`/app/learn/assignments/${qa.body.id}?view=submissions`);
    await expect(teacher.getByTestId("preview-quiz")).toHaveAttribute("href", `/app/learn/quiz/${quiz.body.id}`);

    await student.goto(`/app/learn/assignments/${qa.body.id}`);
    await student.getByTestId("start-assignment-quiz").click();
    await expect(student.getByTestId("assignment-quiz-note")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await shots(student, "17-assignment-quiz-intro", info);
    await student.getByTestId("start-quiz").click();
    await student.getByTestId("answer-input").fill("6");
    await student.getByTestId("next").click();
    await expect(student.getByTestId("quiz-count")).toHaveText("2 / 2");
    await student.getByTestId("answer-input").fill("12");
    await expect(student.getByTestId("feedback")).toHaveCount(0);
    await student.getByTestId("to-review").click();
    await expect(student.getByTestId("submit-test")).toHaveText("Hand in");
    await student.getByTestId("submit-test").click();
    await expect(student.getByTestId("quiz-submitted")).toContainText("2 answers saved");
    await expect(student.getByTestId("quiz-results")).toHaveCount(0);
    await shots(student, "18-assignment-quiz-handed-in", info);
    await student.getByTestId("back-to-assignment").click();
    await expect(student.getByTestId("quiz-handed-in")).toBeVisible();
    await teacher.reload();
    // Auto-graded draft: Q1 right (2), Q2 wrong (0), waiting for review.
    await expect(teacher.getByTestId("submissions-table")).toContainText("Needs review");
    await expect(teacher.getByTestId("submissions-table")).toContainText("2 / 4");

    await sctx.close();
    await teacher.context().close();
  });
});
