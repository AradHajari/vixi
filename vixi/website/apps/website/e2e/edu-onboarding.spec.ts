// Landing → sign up → chat, end to end on one build (docs/education/ACCESS.md "Onboarding"). Vixi AI is personal: a
// teacher comes from /for/teachers, signs up with the role preselected and lands in chat with teacher suggestions; a
// student does the same from /for/students and gets student suggestions ("Quiz me on…" fills the composer); someone
// setting up a school (/signup?for=school) is sent to /for/schools (sales). Then the study loop: a flashcards card in
// chat → "Study now" opens the review overlay over the chat → closing returns to the same chat; the due chip above
// the composer opens the review of everything due. Mock only.
// Screens of the whole journey go to evidence/L7-full (light + dark, desktop + Pixel 7).
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, apiAs, expect, isMobile, newContext, test, uniqueEmail } from "./fixtures";

const EVIDENCE = evidenceDir("L7-full", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L7-full"));
const PASSWORD = "correct-horse-42";

async function shots(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(EVIDENCE, `${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}
async function freshPage(browser: Browser, info: TestInfo, watch: (p: Page) => void) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const page = await context.newPage();
  watch(page);
  return page;
}
/** Fills the sign-up form (role already chosen by the link) and submits it. */
async function fillSignup(page: Page, name: string, email: string) {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
}
/** The hero's primary call to action on an education landing page. */
const heroCta = (page: Page) => page.locator('main a[href*="/signup?for="]').first();
// The starter tiles are their own block under the composer now ("starters", which carries the role); the hero above it
// ("chat-empty") is only Vixi and the question.
const chips = (page: Page) => page.getByTestId("starters").getByTestId("suggestion");
/**
 * The first-run welcome a fresh account lands on: School is preselected with the sign-up role. Continue (School maps to
 * no one-tap app, so there is no connect step) leads to the role's starters.
 */
async function passWelcome(page: Page, who: "teacher" | "student") {
  const welcome = page.getByTestId("first-run");
  await expect(welcome).toBeVisible({ timeout: BOOT_TIMEOUT });
  await expect(welcome.locator('[data-interest="school"]')).toHaveAttribute("aria-checked", "true");
  await expect(welcome.getByTestId("school-role").getByRole("radio", { name: who === "teacher" ? "I'm a teacher" : "I'm a student" })).toHaveAttribute("aria-checked", "true");
  await welcome.getByTestId("first-run-continue").click();
  await expect(welcome).toHaveCount(0);
}
/** The role grid: its three curated tiles (label + text) first, then one general tile. */
async function expectRoleTiles(page: Page, role: "teacher" | "student", texts: string[]) {
  await expect(page.getByTestId("starters")).toHaveAttribute("data-role", role);
  await expect(chips(page)).toHaveCount(4);
  for (const [i, text] of texts.entries()) await expect(chips(page).nth(i)).toContainText(text);
}
const appNav = (page: Page) => page.getByRole("navigation", { name: "App" }).filter({ visible: true });

/** Landing page → hero CTA → sign up with the role preselected → chat. */
async function signUpFrom(page: Page, info: TestInfo, who: "teacher" | "student", name: string) {
  await page.goto(`/for/${who}s`);
  const cta = heroCta(page);
  await expect(cta).toHaveAttribute("href", new RegExp(`/signup\\?for=${who}$`));
  await shots(page, `${who === "teacher" ? "01" : "04"}-landing-${who}s`, info);
  await cta.click();
  await page.waitForURL(new RegExp(`/signup\\?for=${who}`));
  const roles = page.getByTestId("signup-role");
  await expect(roles.getByRole("radio")).toHaveCount(2); // student | teacher: schools go to sales
  await expect(roles.getByRole("radio", { name: who === "teacher" ? "A teacher" : "A student" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("signup-plan-free")).toHaveCount(0); // education sign-ups pick a role, not a plan
  await noHorizontalScroll(page);
  await shots(page, `${who === "teacher" ? "02" : "05"}-signup-${who}`, info);

  await fillSignup(page, name, uniqueEmail(who, info));
  await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
  // The welcome comes first and hides the composer; the chat is there once it is passed.
  await passWelcome(page, who);
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
  expect((await apiAs<{ role: string }>(page, "GET", "/v1/edu/profile")).body.role).toBe(who);
  // No Learn tab any more; Work is only for company orgs.
  await expect(appNav(page).getByRole("link", { name: "Learn", exact: true })).toHaveCount(0);
  await expect(appNav(page).getByRole("link", { name: "Work", exact: true })).toHaveCount(0);
}

test.describe.serial("education onboarding: landing → sign up → chat", () => {
  test.skip(!MOCK, "uses the mock's chat scenarios and seeded student");
  test.describe.configure({ timeout: 240_000 });

  test("teacher: /for/teachers → sign up as teacher → chat with teacher suggestions", async ({ browser, watch }, info) => {
    const page = await freshPage(browser, info, watch);
    await signUpFrom(page, info, "teacher", "Tara Teacher");
    await expectRoleTiles(page, "teacher", ["Make a quiz with answer key", "Grade a stack of worksheets", "Grade my Google Classroom assignment"]);
    await noHorizontalScroll(page);
    await shots(page, "03-chat-teacher", info);
    await page.context().close();
  });

  test("student: /for/students → sign up as student → student suggestions; Quiz me on… fills the composer", async ({ browser, watch }, info) => {
    const page = await freshPage(browser, info, watch);
    await signUpFrom(page, info, "student", "Sam Student");
    await expectRoleTiles(page, "student", ["Make flashcards from my notes", "Quiz me on…", "Graph a function"]);
    await noHorizontalScroll(page);
    await shots(page, "06-chat-student", info);
    await chips(page).filter({ hasText: "Quiz me on" }).click();
    const box = page.getByLabel("Message Vixi");
    await expect(box).toHaveValue("Quiz me on ");
    await expect(box).toBeFocused();
    await expect(page.locator('li[data-role="user"]')).toHaveCount(0); // filled, not sent
    await shots(page, "07-quiz-me-prefill", info);
    await page.context().close();
  });

  test("school: /signup?for=school → /for/schools (sales), no sign-up form", async ({ browser, watch }, info) => {
    const page = await freshPage(browser, info, watch);
    await page.goto("/signup?for=school");
    await page.waitForURL((u) => u.pathname === "/for/schools");
    await expect(page.getByLabel("Password")).toHaveCount(0);
    await expect(page.locator("h1")).toHaveCount(1);
    await shots(page, "08-for-schools", info);
    await page.context().close();
  });

  test("study: flashcards card → Study now overlay → back to the same chat; due chip → review", async ({ browser, watch }, info) => {
    // Maya Patel, seeded with "Biology: Photosynthesis" and due cards. Signing in lands in chat too.
    const page = await freshPage(browser, info, watch);
    await page.goto("/signin");
    await page.getByLabel("Email").fill("student@hermes.test");
    await page.getByLabel("Password").fill("student-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/app", { timeout: BOOT_TIMEOUT });
    const box = page.getByLabel("Message Vixi");
    await expect(box).toBeVisible({ timeout: BOOT_TIMEOUT });
    const chip = page.getByTestId("due-chip");
    await expect(chip).toContainText(/\d+ cards? due · Review/);
    await shots(page, "09-chat-due-chip", info);

    // A flashcards reply → the deck card with Study now.
    await box.fill("make me flashcards on photosynthesis");
    await box.press("Enter");
    await expect(page.locator('li[data-role="assistant"]').last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    const card = page.getByTestId("deck-card").last();
    await expect(card).toContainText("12 cards");
    await card.scrollIntoViewIfNeeded();
    await shots(page, "10-chat-deck-card", info);
    const chatUrl = page.url();
    expect(new URL(chatUrl).searchParams.get("s")).toBeTruthy();

    await card.getByTestId("deck-study-now").click();
    await expect(page).toHaveURL(/[?&]study=deck:[\w-]+/);
    const overlay = page.getByTestId("study-overlay");
    await expect(overlay).toHaveAttribute("data-study", /^deck:/);
    await expect(overlay.getByTestId("review")).toBeVisible();
    await noHorizontalScroll(page);
    await shots(page, "11-deck-overlay", info);
    if (isMobile(info)) await overlay.getByTestId("flip-card").click(); else await page.keyboard.press("Space");
    await expect(overlay.getByTestId("ratings")).toBeVisible();
    await shots(page, "12-deck-overlay-back", info);
    await overlay.locator('[data-rating="3"]').click();

    // Close → the same chat, its deck card still there.
    await page.getByTestId("study-overlay-close").click();
    await expect(overlay).toHaveCount(0);
    expect(page.url()).toBe(chatUrl);
    await expect(page.getByTestId("deck-card").last()).toBeVisible();
    await shots(page, "13-back-in-chat", info);

    // The due chip → the review of everything due; Esc closes it.
    await chip.click();
    await expect(overlay).toHaveAttribute("data-study", "review");
    await expect(overlay.getByTestId("review-title")).toHaveText("Due today");
    await shots(page, "14-review-overlay", info);
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    expect(page.url()).toBe(chatUrl);
    await page.context().close();
  });
});
