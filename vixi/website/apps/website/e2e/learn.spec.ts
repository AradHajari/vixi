// Vixi AI for Education, student side: study tools open as overlays over chat (/app?study=…). Due chip → review;
// study set overlay → deck (import) → review with ratings → quiz with every question kind → results → retry missed →
// print view; timed test; plan + calendar; notes with math; old /app/learn links land in the overlay. Mock only.
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, MOCK, apiAs, mockPost, signUp, sleepInstance, isMobile } from "./fixtures";
import type { Page, TestInfo } from "@playwright/test";

test.skip(!MOCK, "learn flows run against the mock (seeded study set)");

const EVIDENCE = evidenceDir("L3", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L3"));

/** Screenshot in both themes: evidence/L3/learn-<name>-<project>-<light|dark>.png. */
async function shots(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  const orig = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(EVIDENCE, `learn-${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, orig);
}

async function seededStudent(page: Page, info: TestInfo, tag: string) {
  const { email } = await signUp(page, info, tag);
  await mockPost("/__mock/edu/seed", { email, role: "student" });
  await page.evaluate(() => { try { localStorage.setItem("hermes:theme", "light"); } catch { /* */ } });
  return email;
}

async function biologySet(page: Page) {
  return (await apiAs<Array<{ id: string; title: string }>>(page, "GET", "/v1/edu/sets")).body.find((s) => s.title.startsWith("Biology"))!;
}

/** Opens a study overlay by deep link and waits for it. */
async function openStudy(page: Page, target: string) {
  await page.goto(`/app?study=${target}`);
  await expect(page.getByTestId("study-overlay")).toHaveAttribute("data-study", target, { timeout: 60_000 });
}

test.describe("learn (student)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("due chip → review; set overlay → deck → review → quiz (all kinds) → results → retry missed → print", async ({ page }, info) => {
    await seededStudent(page, info, "learn");

    // Chat: no Learn tab; a quiet due chip above the composer opens the review overlay.
    await page.goto("/app");
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: "Learn", exact: true })).toHaveCount(0);
    const chip = page.getByTestId("due-chip");
    await expect(chip).toContainText(/\d+ cards? due · Review/);
    await shots(page, "chat-due-chip", info);
    await chip.click();
    await expect(page.getByTestId("study-overlay")).toHaveAttribute("data-study", "review");
    await expect(page.getByTestId("review")).toBeVisible();
    await page.getByTestId("study-overlay-close").click();
    await expect(page.getByTestId("study-overlay")).toHaveCount(0);
    await expect(page).toHaveURL(/\/app$/);

    // Old Learn links land in the overlay; the rest in chat.
    const set = await biologySet(page);
    await page.goto(`/app/learn/sets/${set.id}?tab=notes`);
    await expect(page).toHaveURL(new RegExp(`/app\\?study=set:${set.id}:notes$`));
    await page.goto("/app/learn/classes");
    await expect(page).toHaveURL(/\/app$/);

    // Study set overlay
    await openStudy(page, `set:${set.id}`);
    await expect(page.getByTestId("set-title")).toHaveText("Biology: Photosynthesis");
    for (const t of ["notes", "cards", "quizzes", "tests", "plan", "chat"]) await expect(page.locator(`[data-tab="${t}"]`)).toBeVisible();
    await expect(page.getByTestId("sources")).toContainText("Photosynthesis chapter.pdf");
    await shots(page, "set-notes", info);
    await page.getByTestId("turn-into").click();
    const menu = page.getByRole("menu", { name: "Turn into" });
    await expect(menu.getByRole("menuitem", { name: /Flashcards/ })).toHaveAttribute("href", /\/app\?q=.*set=.*mode=explain/);
    await shots(page, "set-turn-into", info);
    await page.keyboard.press("Escape");

    // Flashcards tab → deck
    await page.locator('[data-tab="cards"]').click();
    await expect(page.getByTestId("tab-cards")).toBeVisible();
    await page.getByTestId("deck-row").first().click();
    await expect(page.getByTestId("deck-page")).toBeVisible();
    await expect(page.getByTestId("card-row")).toHaveCount(12);
    await shots(page, "deck", info);

    // Import from a Quizlet paste
    await page.getByTestId("deck-more").click();
    await page.getByRole("menuitem", { name: /Import cards/ }).click();
    await page.getByLabel("Cards to import").fill("Glucose\tC6H12O6, the sugar plants make\nATP\tThe cell's energy currency");
    await expect(page.getByTestId("import-preview")).toContainText("2 cards found");
    await shots(page, "deck-import", info);
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("card-row")).toHaveCount(14);

    // Review session with ratings
    await page.getByTestId("study-now").click();
    await expect(page.getByTestId("review")).toBeVisible();
    await expect(page.getByTestId("flip-card")).toHaveAttribute("data-flipped", "false");
    await shots(page, "review-front", info);
    if (isMobile(info)) await page.getByTestId("flip-card").click();
    else await page.keyboard.press("Space");
    await expect(page.getByTestId("flip-card")).toHaveAttribute("data-flipped", "true");
    await expect(page.getByTestId("ratings")).toBeVisible();
    for (const r of [1, 2, 3, 4]) await expect(page.getByTestId(`interval-${r}`)).toHaveText(/^(<1m|\d+(\.\d)?(m|h|d|mo|y))$/);
    await page.waitForTimeout(400);
    await shots(page, "review-back", info);
    const count = page.getByTestId("review-count");
    const before = await count.innerText();
    // Again (1) keeps the card in the session; then Good on the next ones.
    if (isMobile(info)) await page.locator('[data-rating="1"]').click(); else await page.keyboard.press("1");
    await expect(count).not.toHaveText(before);
    for (let i = 0; i < 2; i++) {
      await page.getByTestId("show-answer").click();
      if (isMobile(info)) await page.locator('[data-rating="3"]').click(); else await page.keyboard.press("3");
      await page.waitForTimeout(150);
    }

    // Quiz with every question kind
    await openStudy(page, `set:${set.id}:quizzes`);
    await page.getByTestId("quiz-row").first().click();
    await expect(page.getByTestId("study-overlay")).toHaveAttribute("data-study", /^quiz:/);
    await expect(page.getByTestId("quiz-player")).toBeVisible();
    const q = page.getByTestId("question");
    const next = () => page.getByTestId("next").click();

    await expect(q).toHaveAttribute("data-kind", "mcq");
    await shots(page, "quiz-question", info);
    await q.locator('[data-choice="a"]').click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await shots(page, "quiz-feedback", info);
    await next();

    await expect(q).toHaveAttribute("data-kind", "multi");
    for (const c of ["a", "b", "d"]) await q.locator(`[data-choice="${c}"]`).click(); // d (glucose) is wrong
    await q.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "false");
    await expect(q.locator('[data-choice="c"]')).toHaveAttribute("data-state", "missed");
    await expect(q.locator('[data-choice="d"]')).toHaveAttribute("data-state", "wrong");
    await shots(page, "quiz-wrong", info);
    await next();

    await expect(q).toHaveAttribute("data-kind", "truefalse");
    await q.locator('[data-choice="false"]').click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await next();

    await expect(q).toHaveAttribute("data-kind", "fill");
    await q.getByTestId("answer-input").fill("rubisco");
    await q.getByTestId("answer-input").press("Enter");
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await next();

    await expect(q).toHaveAttribute("data-kind", "numeric");
    await q.getByTestId("answer-input").fill("6");
    await q.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await next();

    await expect(q).toHaveAttribute("data-kind", "math");
    await q.getByTestId("answer-input").fill("3 + 4t");
    await q.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await expect(page.getByTestId("feedback").locator(".katex").first()).toBeVisible();
    await next();

    await expect(q).toHaveAttribute("data-kind", "order");
    await shots(page, "quiz-order", info);
    await q.getByRole("button", { name: "Check" }).click(); // leave it shuffled: a miss to retry later
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "false");
    await next();

    await expect(q).toHaveAttribute("data-kind", "short");
    await q.getByTestId("answer-input").fill("It releases the oxygen that animals breathe and makes glucose, the food at the base of food chains.");
    await q.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("feedback")).toBeVisible();
    await page.getByTestId("next").click(); // See results

    await expect(page.getByTestId("quiz-results")).toBeVisible();
    await expect(page.getByTestId("results-count")).toContainText(/of 8 correct/);
    await expect(page.getByTestId("topic-rows").locator("li")).not.toHaveCount(0);
    await page.waitForTimeout(800);
    await shots(page, "quiz-results", info);

    await page.getByTestId("review-answers").click();
    await expect(page.getByTestId("quiz-answers").getByTestId("question")).toHaveCount(8);
    await page.getByRole("button", { name: "Results" }).click();

    // Retry missed: the order (and multi) questions only.
    const started = page.waitForResponse((r) => /\/v1\/edu\/quizzes\/[^/]+\/attempts$/.test(r.url()) && r.request().method() === "POST");
    await page.getByTestId("retry-missed").click();
    await started;
    await expect(page.getByTestId("quiz-count")).toHaveText(/^1 \/ [1-7]$/);
    let guard = 0;
    while ((await q.getAttribute("data-kind")) !== "order" && guard++ < 4) {
      await q.locator("[data-choice]").first().click();
      if (await q.getByRole("button", { name: "Check" }).isVisible()) await q.getByRole("button", { name: "Check" }).click();
      await next();
    }
    await expect(q).toHaveAttribute("data-kind", "order");
    // Sort into a, b, c, d with the move buttons.
    for (const [i, id] of ["a", "b", "c", "d"].entries()) {
      for (let k = 0; k < 4; k++) {
        const order = await q.locator("li[data-choice]").evaluateAll((els) => els.map((e) => e.getAttribute("data-choice")));
        const at = order.indexOf(id);
        if (at <= i) break;
        await q.locator(`li[data-choice="${id}"]`).getByRole("button", { name: /up$/ }).click();
      }
    }
    await q.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await page.getByTestId("next").click();
    await expect(page.getByTestId("quiz-results")).toContainText("missed questions");

    // Print view with and without the key
    const quizId = page.url().match(/study=quiz:([0-9a-f-]{36})/)![1]!;
    await page.goto(`/app/learn/print/quiz/${quizId}`);
    await expect(page.getByTestId("print-question")).toHaveCount(8);
    await expect(page.getByTestId("name-box")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "App" })).toHaveCount(0);
    await shots(page, "print-quiz", info, { fullPage: true });
    await page.getByTestId("with-key").click();
    await expect(page.getByTestId("print-key").first()).toBeVisible();
    await expect(page.getByTestId("name-box")).toHaveCount(0);
    await shots(page, "print-quiz-key", info, { fullPage: true });

    await sleepInstance(page);
  });

  test("timed test, plan + calendar, notes with math", async ({ page }, info) => {
    await seededStudent(page, info, "learn2");
    const set = await biologySet(page);
    const detail = (await apiAs<{ quizzes: Array<{ id: string }> }>(page, "GET", `/v1/edu/sets/${set.id}`)).body;
    const full = (await apiAs<{ questions: unknown[] }>(page, "GET", `/v1/edu/quizzes/${detail.quizzes[0]!.id}`)).body;
    const made = await apiAs<{ id: string }>(page, "POST", "/v1/edu/quizzes", { title: "Unit 4 practice test", setId: set.id, mode: "test", timeLimitSec: 600, examFormat: "Unit test", questions: full.questions.slice(0, 4) });
    expect(made.status).toBe(201);

    // Tests tab → start → answer, flag, review, submit
    await openStudy(page, `set:${set.id}:tests`);
    await page.getByTestId("test-row").click();
    await expect(page.getByTestId("quiz-intro")).toContainText("10 minutes");
    await shots(page, "test-intro", info);
    await page.getByTestId("start-quiz").click();
    await expect(page.getByTestId("timer")).toHaveText(/^(10:00|9:5\d)$/);
    const q = page.getByTestId("question");
    await q.locator('[data-choice="a"]').click();
    await expect(page.getByTestId("feedback")).toHaveCount(0); // no answers during a test
    await page.getByTestId("flag").click();
    await shots(page, "test-question", info);
    await page.getByTestId("next").click();
    await q.locator('[data-choice="a"]').click();
    await q.locator('[data-choice="b"]').click();
    await page.getByRole("navigation", { name: "Questions" }).getByRole("button", { name: /^Question 4/ }).click();
    await page.getByTestId("to-review").click();
    await expect(page.getByTestId("test-review")).toContainText("2 of 4 answered · 1 flagged");
    await shots(page, "test-review", info);
    await page.getByTestId("submit-test").click();
    await expect(page.getByTestId("quiz-results")).toBeVisible();
    await expect(page.getByTestId("results-count")).toContainText("of 4 correct");
    await page.getByTestId("review-answers").click();
    await expect(page.getByTestId("quiz-answers").getByTestId("feedback").first()).toBeVisible();

    // Plan: check off, add to calendar
    await openStudy(page, `set:${set.id}:plan`);
    await page.getByTestId("tab-plan").getByRole("link").first().click();
    await expect(page.getByTestId("plan-view")).toBeVisible();
    const open = page.locator('[data-testid="plan-item"][data-done="false"]').first();
    const title = await open.locator("p").first().innerText();
    await open.getByRole("checkbox").click();
    await expect(page.locator('[data-testid="plan-item"]', { hasText: title })).toHaveAttribute("data-done", "true");
    await shots(page, "plan", info);
    await page.getByTestId("add-to-calendar").click();
    await expect(page.getByTestId("calendar-agenda")).toBeVisible();
    await page.getByTestId("calendar-google").click();
    await expect(page.getByTestId("calendar-done")).toContainText("Google calendar");
    await shots(page, "plan-calendar", info);

    // Notes with KaTeX
    await openStudy(page, `set:${set.id}:notes`);
    await page.getByTestId("tab-notes").getByRole("link").first().click();
    await expect(page.getByTestId("study-overlay")).toHaveAttribute("data-study", /^notes:/);
    await expect(page.getByTestId("notes-body").locator(".katex-display")).toBeVisible();
    await expect(page.getByTestId("citations")).toContainText("Photosynthesis chapter.pdf");
    await shots(page, "notes", info);

    // Esc closes the overlay: back in chat.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("study-overlay")).toHaveCount(0);
    await expect(page.getByLabel("Message Vixi")).toBeVisible();

    await sleepInstance(page);
  });
});
