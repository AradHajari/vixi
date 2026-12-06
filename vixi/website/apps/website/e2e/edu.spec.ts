import { evidenceDir } from "./evidence";
import { expect, isMobile, shot, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EDU_RUNS } from "../lib/edu-runs";

const EVIDENCE = evidenceDir("", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence"));

/**
 * Vixi AI for Education: /education, /for/students, /for/teachers, /for/schools (components/edu, lib/edu.ts) and the
 * school plans on /pricing. Console errors fail every test (fixtures). Full-page screenshots go to evidence/L5/.
 */
const PAGES = [
  { path: "/education", name: "education", run: "hub-overview", tabs: ["tutor", "quizzes", "flashcards", "match", "grading", "camera"] },
  { path: "/for/students", name: "students", run: "student-study", tabs: ["tutor", "quizzes", "flashcards", "match", "plan", "camera"] },
  { path: "/for/teachers", name: "teachers", run: "teacher-grading", tabs: ["grading", "camera", "lms", "tutor"] },
] as const;
/** /for/schools is a contact page (a school deployment is set up with our team): no run, no tabs, no signup. */
const SCHOOLS = { path: "/for/schools", name: "schools" } as const;
const CONTACT = /^mailto:sales@tavix\.dev/;

const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

/** Select a tool tab and bring its demo into view (on phones it sits below the copy; demos start when seen). */
async function openTab(page: Page, id: string) {
  await page.locator("#tools").scrollIntoViewIfNeeded();
  await page.locator(`#tab-${id}`).click();
  await page.locator(`#panel-${id} .tool-well`).scrollIntoViewIfNeeded();
  return page.locator(`#panel-${id}`);
}

/** Scroll the whole page once so lazy demos mount and reveals fire (for the screenshot). */
async function scrollThrough(page: Page) {
  const h = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < h; y += 700) { await page.evaluate((v) => window.scrollTo(0, v), y); await page.waitForTimeout(60); }
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** The recorded run in #demo loads its sources, has a poster and captions, and plays (muted, looping). */
async function expectRunPlays(page: Page, run: string) {
  const v = page.locator(`#demo video[data-run="${run}"]`);
  await expect(v).toBeVisible();
  await expect(v).toHaveAttribute("poster", `/edu/runs/${run}.jpg`);
  await expect(v.locator("source")).toHaveCount(2);
  await expect(v.locator("track")).toHaveCount(1);
  await expect(v.locator("track")).not.toHaveAttribute("default", /.*/);
  // Playwright's WebKit build has no H.264/HEVC decoder, so the film never loads there; real Safari is covered by the iOS/Safari lane.
  if (page.context().browser()?.browserType().name() === "webkit") return;
  await expect.poll(() => v.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const d = await v.evaluate((el: HTMLVideoElement) => ({ muted: el.muted, loop: el.loop, duration: el.duration, w: el.videoWidth, h: el.videoHeight }));
  expect(d).toMatchObject({ muted: true, loop: true });
  expect(d.duration).toBeGreaterThanOrEqual(8);
  expect(d.duration).toBeLessThanOrEqual(20);
  expect(d.w / d.h).toBeCloseTo(1.6, 2);
  await expect.poll(() => v.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.3);
  // captions are off until the CC button turns them on (keyboard: focus + Enter); its .vtt has a cue per step
  const mode = () => v.evaluate((el: HTMLVideoElement) => el.textTracks[0]?.mode);
  const cc = page.locator("#demo").getByTestId("run-cc");
  await expect(cc).toHaveAttribute("aria-pressed", "false");
  await expect(cc).toHaveAccessibleName("Captions");
  expect(await mode()).not.toBe("showing");
  await cc.focus();
  await page.keyboard.press("Enter");
  await expect(cc).toHaveAttribute("aria-pressed", "true");
  await expect.poll(mode).toBe("showing");
  await expect.poll(() => v.evaluate((el: HTMLVideoElement) => el.textTracks[0]?.cues?.length ?? 0)).toBeGreaterThanOrEqual(4);
  await cc.click();
  await expect(cc).toHaveAttribute("aria-pressed", "false");
  await expect.poll(mode).toBe("hidden");
  await cc.blur();
}

/** Serve the run videos as 404s (the deliberate misses log "Failed to load resource"). */
const breakRuns = (page: Page) => page.route(/\/edu\/runs\/.+\.(webm|mp4)$/, (r) => r.fulfill({ status: 404, body: "" }));

test.describe("run videos that fail to load", () => {
  test.use({ allowConsole: [/Failed to load resource: the server responded with a status of 404/] });
  for (const p of PAGES.filter((x) => EDU_RUNS[x.run].recorded)) {
    test(`${p.path}: falls back to the live demo`, async ({ page }) => {
      await breakRuns(page);
      await page.goto(p.path);
      await page.locator("#demo").scrollIntoViewIfNeeded();
      await expect(page.locator("#demo [data-demo]:visible").first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator("#demo video")).toHaveCount(0);
    });
  }

  test("films play: batch grading reaches the passback (the teachers' run slot), phone capture lands the pages", async ({ page }) => {
    await breakRuns(page);
    await page.goto("/for/teachers");
    await page.locator("#demo").scrollIntoViewIfNeeded();
    const film = page.locator("#demo [data-demo='edu.batch']:visible");
    await film.scrollIntoViewIfNeeded();
    await expect(film.getByText("Drafted all 28.").first()).toBeVisible({ timeout: 30_000 });
    const camera = await openTab(page, "camera");
    await expect(camera.getByText("Check my answers to questions 1 to 3.")).toBeVisible({ timeout: 20_000 });
  });

});

test(`${SCHOOLS.path}: a contact page with what a deployment includes, and no signup`, async ({ page }, info) => {
  const res = await page.goto(SCHOOLS.path);
  expect(res?.status()).toBe(200);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Contact us" }).first()).toHaveAttribute("href", CONTACT);
  // The site header's "Get Vixi" is fine; the page itself has no sign-up.
  await expect(page.locator('main a[href*="/signup"]')).toHaveCount(0);
  await expect(page.locator("#demo")).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.locator("#features li")).toHaveCount(6);
  const contact = page.locator("#contact");
  await expect(contact.getByRole("heading", { name: "Talk to us about your school." })).toBeVisible();
  await expect(contact.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", CONTACT);
  await expect(page.getByText(/per student per month|Start with a few classes/)).toHaveCount(0);
  await expect(page.locator("#faq details")).not.toHaveCount(0);
  const og = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(og).toContain(`${SCHOOLS.path}/opengraph-image`);
  await noOverflow(page);
  await scrollThrough(page);
  await shot(page, "L5", SCHOOLS.name, info, { fullPage: true });
});

for (const p of PAGES.filter((x) => EDU_RUNS[x.run].recorded)) {
  test(`${p.path}: run section`, async ({ page }, info) => {
    await page.goto(p.path);
    const demo = page.locator("#demo");
    await demo.scrollIntoViewIfNeeded();
    await expectRunPlays(page, p.run);
    await page.waitForTimeout(1500);
    // evidence/L5/runs-<page>-<project>.png: the page's run section with the video playing
    mkdirSync(join(EVIDENCE, "L5"), { recursive: true });
    await demo.screenshot({ path: join(EVIDENCE, "L5", `runs-${p.name}-${info.project.name}.png`), style: "header.sticky { visibility: hidden !important; }" });
  });
}

for (const p of PAGES) {
  test(`${p.path}: hero, trust strip, run slot, tool tabs, FAQ, CTA and no overflow`, async ({ page }, info) => {
    const res = await page.goto(p.path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.getByRole("link", { name: /Get Vixi/ }).first()).toBeVisible();
    // the "see how it works" slot: the recorded run (poster, then the loop plays once it is on screen), or the live
    // demo for a run that isn't recorded yet
    await page.locator("#demo").scrollIntoViewIfNeeded();
    if (EDU_RUNS[p.run].recorded) await expectRunPlays(page, p.run);
    else await expect(page.locator("#demo [data-demo]:visible").first()).toBeVisible();
    // tabs: one per tool, the first one selected, and its panel mounts a live demo
    const tabs = page.getByRole("tablist").getByRole("tab");
    await expect(tabs).toHaveCount(p.tabs.length);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await page.locator(`#tab-${p.tabs[1]}`).click();
    await expect(page.locator(`#tab-${p.tabs[1]}`)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`#panel-${p.tabs[1]} [data-demo]`)).toBeVisible();
    // keyboard: arrow right moves to the next tab
    await page.locator(`#tab-${p.tabs[1]}`).press("ArrowRight");
    await expect(page.locator(`#tab-${p.tabs[2]}`)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#faq details")).not.toHaveCount(0);
    await expect(page.locator("#proof")).toBeVisible();
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toContain(`${p.path}/opengraph-image`);
    await noOverflow(page);
    await scrollThrough(page);
    await shot(page, "L5", p.name, info, { fullPage: true });
  });
}

test("graph in chat: dragging slider a redraws the curve and the formula", async ({ page }) => {
  await page.goto("/for/students");
  const deck = await openTab(page, "tutor");
  const slider = deck.getByTestId("graph-a");
  await expect(slider).toBeVisible({ timeout: 15_000 });
  const before = await deck.getByTestId("graph-path").getAttribute("d");
  await slider.fill("3.2");
  await expect(deck.getByTestId("graph-formula")).toContainText("3.2");
  const after = await deck.getByTestId("graph-path").getAttribute("d");
  expect(after).not.toBe(before);
  // the cubic family: its own formula and roots
  await deck.getByRole("radio", { name: "x³" }).click();
  await expect(deck.getByTestId("graph-formula")).toContainText("x³");
});

test("quiz in chat: a wrong pick is marked, the right one shown, with the textbook page", async ({ page }) => {
  await page.goto("/for/students");
  const panel = await openTab(page, "quizzes");
  await panel.getByTestId("quiz-option-0").click({ timeout: 15_000 });
  await expect(panel.getByTestId("quiz-verdict")).toHaveText("Not quite. The right answer is marked.");
  await expect(panel.getByText("Biology ch. 4, p. 12").first()).toBeVisible();
  await panel.getByTestId("quiz-next").click();
  await panel.getByTestId("quiz-option-0").click();
  await expect(panel.getByTestId("quiz-verdict")).toHaveText("Correct.");
  await expect(panel.getByTestId("quiz-summary")).toContainText("1 of 2 right");
});

test("flashcards: flip, rate with the shown intervals, finish the deck", async ({ page }) => {
  await page.goto("/for/students");
  const panel = await openTab(page, "flashcards");
  await expect(panel.getByTestId("rate-good")).toBeDisabled({ timeout: 15_000 });
  await expect(panel.getByTestId("interval-good")).toHaveText("10 min");
  await expect(panel.getByTestId("interval-easy")).toHaveText("4 days");
  for (let i = 0; i < 5; i++) {
    await expect(panel.getByTestId("cards-progress")).toHaveText(`${i + 1} of 5`);
    await panel.getByTestId("card-flip").click();
    await expect(panel.getByTestId("card-flip")).toHaveAttribute("data-back", "true");
    if (i === 1) await expect(panel.getByTestId("interval-good")).toHaveText("8 days"); // a card known for 3 days
    await panel.getByTestId(i === 0 ? "rate-again" : "rate-good").click();
  }
  await expect(panel.getByTestId("cards-done")).toContainText("5 cards done.");
  await expect(panel.getByTestId("cards-done")).toContainText("1 card goes back into today’s queue.");
});

test("match game: a wrong pair clears, three right pairs finish the round", async ({ page }) => {
  await page.goto("/education");
  const panel = await openTab(page, "match");
  await panel.getByTestId("match-t0").click({ timeout: 15_000 });
  await panel.getByTestId("match-d1").click();
  await expect(panel.getByTestId("match-count")).toHaveText("0 of 3 pairs");
  await page.waitForTimeout(500); // the wrong pair shakes, then clears
  for (const i of [0, 1, 2]) {
    await expect(panel.getByTestId(`match-t${i}`)).toBeEnabled();
    await panel.getByTestId(`match-t${i}`).click();
    await panel.getByTestId(`match-d${i}`).click();
    await expect(panel.getByTestId(`match-t${i}`)).toHaveAttribute("data-matched", "true");
  }
  await expect(panel.getByTestId("match-done")).toHaveText("All matched in 4 moves.");
});

test("pricing shows the education plans, and the nav and footer link the education pages", async ({ page }, info) => {
  await page.goto("/pricing");
  const edu = page.locator("#education");
  await edu.scrollIntoViewIfNeeded();
  // No paid student plan: billing has only free/plus/pro (/v1/config), so no student price and no "Student Plus"
  await expect(edu.getByText(/7[.,]99/)).toHaveCount(0);
  await expect(edu.getByText(/student plus/i)).toHaveCount(0);
  await expect(edu.getByText("$4", { exact: true })).toHaveCount(0);
  await expect(edu.getByText("Custom", { exact: true })).toHaveCount(2);
  // School and District are set up with our team: both go to the contact block, never to a signup
  await expect(edu.getByRole("link", { name: "Contact us" })).toHaveCount(2);
  for (const a of await edu.getByRole("link", { name: "Contact us" }).all()) await expect(a).toHaveAttribute("href", "/for/schools#contact");
  await expect(edu.locator('a[href*="for=school"]')).toHaveCount(0);
  await noOverflow(page);
  await shot(page, "L5", "pricing-education", info);
  const footer = page.locator("footer");
  for (const href of ["/education", "/for/students", "/for/teachers", "/for/schools"]) await expect(footer.locator(`a[href="${href}"]`)).toHaveCount(1);
  if (!isMobile(info)) {
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Features" }).hover();
    const panel = page.locator("#mm-p-features");
    // One Education entry (students, teachers and schools are reached from /education and the footer).
    await expect(panel.getByRole("link", { name: /^Education/ })).toHaveAttribute("href", "/education");
  }
});

test("reduced motion: the demos show their final frame", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto("/for/teachers");
  const panel = await openTab(page, "lms");
  await expect(panel.getByText("Sent", { exact: true })).toBeVisible();
  await ctx.close();
});
