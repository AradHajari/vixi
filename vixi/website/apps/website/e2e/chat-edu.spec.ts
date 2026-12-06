// L3.1 (Vixi AI for Education, chat): graph blocks, live study cards (deck → "Study now" overlay, inline quiz → full
// screen overlay), the study-mode chip (metadata.edu on the chat request), the composer "+" menu and the chat PDF
// export.
// Mock-only (canned agent scenarios from packages/mock-api/src/edu.ts chatReply).
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, TestInfo } from "@playwright/test";
import { API, BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, apiAs, expect, isMobile, test } from "./fixtures";

const EVIDENCE = evidenceDir("L3", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L3"));
const assistant = (page: Page) => page.locator('li[data-role="assistant"]');

/** Screenshot in both themes (the theme switches live: CSS variables + the graph's theme observer). */
async function snap(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(EVIDENCE, `chat-${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
}

async function newChat(page: Page) {
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
}
async function send(page: Page, text: string) {
  await page.getByLabel("Message Vixi").fill(text);
  await page.keyboard.press("Enter");
  await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
}

test.describe("chat: education", () => {
  test.skip(!MOCK, "uses the mock agent's education scenarios");
  test.describe.configure({ timeout: REPLY_TIMEOUT * 3 + BOOT_TIMEOUT });

  test("graph block: sliders redraw, zoom, hover, full screen", async ({ appPage: page }, info) => {
    await newChat(page);
    await send(page, "graph y = a sin(bx) please");
    const graph = page.getByTestId("graph").last();
    await expect(graph).toBeVisible();
    await expect(graph.getByTestId("graph-title")).toHaveText("y = a·sin(bx)");
    await expect(graph.getByTestId("graph-legend")).toContainText("y = a sin(bx)");
    const path = graph.getByTestId("graph-path").first();
    const before = await path.getAttribute("d");
    expect(before && before.length > 20).toBeTruthy();
    await graph.getByTestId("graph-slider-a").fill("3");
    await expect(graph.getByText("a = 3.0")).toBeVisible();
    await expect.poll(() => path.getAttribute("d")).not.toBe(before);
    const afterA = await path.getAttribute("d");
    await graph.getByTestId("graph-slider-b").fill("2");
    await expect.poll(() => path.getAttribute("d")).not.toBe(afterA);
    // Zoom buttons change the drawing; reset brings the spec back.
    const grid = await path.getAttribute("d");
    await graph.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => path.getAttribute("d")).not.toBe(grid);
    await graph.getByTestId("graph-reset").click();
    await expect(graph.getByText("a = 2.0")).toBeVisible();
    await expect.poll(() => path.getAttribute("d")).toBe(before);
    if (!info.project.use.isMobile) {
      const box = (await graph.locator("svg[role=img]").boundingBox())!;
      await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2);
      await expect(graph.getByTestId("graph-hover-label")).toContainText(/\(-?[\d.]+, -?[\d.]+\)/);
    }
    await graph.scrollIntoViewIfNeeded();
    await snap(page, "graph", info);
    await graph.getByRole("button", { name: "Full screen" }).click();
    await expect(page.getByRole("dialog", { name: "y = a·sin(bx)" })).toBeVisible();
    await snap(page, "graph-fullscreen", info);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "y = a·sin(bx)" })).toHaveCount(0);
  });

  test("flashcards link → deck card with flip preview and Study now", async ({ appPage: page }, info) => {
    await newChat(page);
    await send(page, "make me flashcards on photosynthesis");
    const card = page.getByTestId("deck-card").last();
    await expect(card).toBeVisible();
    await expect(card).toContainText("Photosynthesis deck");
    await expect(card).toContainText("12 cards");
    const flips = card.getByTestId("flip-card");
    await expect(flips).toHaveCount(3);
    await flips.first().click();
    await expect(flips.first()).toHaveAttribute("data-flipped", "true");
    await expect(card.getByTestId("deck-study-now")).toContainText("Study now · 12 due");
    await expect(card.getByTestId("deck-study-now")).toHaveAttribute("href", /^\/app\?s=[^&]+&study=deck:[\w-]+$/);
    await card.scrollIntoViewIfNeeded();
    await snap(page, "deck-card", info);

    // Study now → review overlay over the same chat; Esc closes it and the chat is still there.
    const chatUrl = page.url();
    await card.getByTestId("deck-study-now").click();
    const overlay = page.getByTestId("study-overlay");
    await expect(overlay).toHaveAttribute("data-study", /^deck:/);
    await expect(overlay.getByTestId("review")).toBeVisible();
    await expect(overlay.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    await snap(page, "deck-overlay", info);
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    expect(page.url()).toBe(chatUrl);
    await expect(page.getByTestId("deck-card").last()).toBeVisible();
  });

  // Fix spec edu-agent-cards A1: models write "Your notes are ready: [..](tavix-notes:..). …" inside a sentence.
  test("a study link inside a sentence still gets its card", async ({ appPage: page }) => {
    await newChat(page);
    await send(page, "make me study notes on photosynthesis");
    const reply = assistant(page).last();
    await expect(reply.getByTestId("notes-card")).toHaveCount(1);
    const link = reply.getByTestId("edu-link");
    await expect(link).toHaveCount(1);
    await expect(link).toHaveClass(/md-link/);
    await expect(reply).toContainText("Read them before the quiz.");
  });

  test("quiz link → plays inline: all questions, instant check, score", async ({ appPage: page }, info) => {
    await newChat(page);
    await send(page, "quiz me on derivatives");
    const card = page.getByTestId("quiz-card").last();
    await expect(card).toContainText("Derivatives quiz");
    await expect(card.getByTestId("quiz-card-progress")).toHaveText("1 / 6");
    const q = card.getByTestId("question");
    const typeAndCheck = async (v: string) => {
      await q.getByTestId("answer-input").fill(v);
      await q.getByRole("button", { name: "Check" }).click();
      await expect(q.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
      await card.getByTestId("quiz-card-next").click();
    };
    // d1 math: x^3 → 3x^2 (equivalent forms count).
    await q.getByTestId("answer-input").fill("3*x^2");
    await q.getByRole("button", { name: "Check" }).click();
    await expect(q.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    // Painted, not just in the DOM: no ancestor keeps it at opacity 0 (the scroll-reveal `.reveal` once did).
    await expect.poll(() => q.getByTestId("feedback").evaluate((el) => {
      let o = 1;
      for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      return o;
    })).toBe(1);
    await card.scrollIntoViewIfNeeded();
    await snap(page, "quiz-card-answered", info);
    await card.getByTestId("quiz-card-next").click();
    // d2 math: a wrong answer shows the expected one, then move on.
    await q.getByTestId("answer-input").fill("-sin(x)");
    await q.getByRole("button", { name: "Check" }).click();
    await expect(q.getByTestId("feedback")).toHaveAttribute("data-correct", "false");
    await expect(q.getByTestId("expected")).toContainText("cos(x)");
    await card.getByTestId("quiz-card-next").click();
    await typeAndCheck("6"); // d3 numeric
    // d4 mcq: picking checks instantly.
    await q.locator('[data-choice="b"]').click();
    await expect(q.locator('[data-choice="b"]')).toHaveAttribute("data-state", "correct");
    await card.getByTestId("quiz-card-next").click();
    await q.locator('[data-choice="true"]').click(); // d5 true/false
    await expect(q.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await card.getByTestId("quiz-card-next").click();
    await q.getByTestId("answer-input").fill("8x + 4"); // d6 chain rule
    await q.getByRole("button", { name: "Check" }).click();
    await expect(q.getByTestId("feedback")).toHaveAttribute("data-correct", "true");
    await card.getByTestId("quiz-card-next").click();
    await expect(card.getByTestId("quiz-card-score")).toHaveText("5 of 6 correct");
    await expect(card.getByRole("link", { name: /Open full screen/ })).toHaveAttribute("href", /\/app\?s=[^&]+&study=quiz:/);
    await expect(card.getByRole("link", { name: /Export PDF/ })).toHaveAttribute("href", /\/app\/learn\/print\/quiz\/.+\?print=1/);
    await card.scrollIntoViewIfNeeded();
    await snap(page, "quiz-card-done", info);
    await card.getByRole("link", { name: /Open full screen/ }).click();
    await expect(page.getByTestId("study-overlay")).toHaveAttribute("data-study", /^quiz:/);
    await expect(page.getByTestId("quiz-player")).toBeVisible();
    await page.getByTestId("study-overlay-close").click();
    await expect(page.getByTestId("study-overlay")).toHaveCount(0);
    await expect(card).toBeVisible();
  });

  // Study modes are built-in skills now (images/hermes-user/.../skills/education), no composer chip.
  test.skip("study-mode chip sends metadata.edu", async ({ appPage: page, account }, info) => {
    await newChat(page);
    const chip = page.getByTestId("study-mode");
    await expect(chip).toContainText("Explain");
    await chip.click();
    await snap(page, "study-mode-menu", info);
    await page.getByTestId("study-mode-socratic").click();
    await expect(chip).toContainText("Socratic");
    await send(page, "Help me with this problem");
    const meta = await fetch(`${API}/__mock/edu/last-chat-metadata?email=${encodeURIComponent(account.email)}`).then((r) => r.json());
    expect(meta).toEqual({ metadata: { edu: { mode: "socratic" } } });

    // "Turn into…" deep link: prefilled (not sent), set context and mode carried on the request.
    const set = await apiAs<{ id: string }>(page, "POST", "/v1/edu/sets", { title: "Chem unit 2" });
    await page.goto(`/app?q=${encodeURIComponent("Make flashcards from my notes")}&set=${set.body.id}&mode=cram`);
    await expect(page.getByLabel("Message Vixi")).toHaveValue("Make flashcards from my notes");
    await expect(page.getByTestId("study-mode")).toContainText("Cram");
    await expect(page).toHaveURL(/\/app$/);
    await page.keyboard.press("Enter");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    const meta2 = await fetch(`${API}/__mock/edu/last-chat-metadata?email=${encodeURIComponent(account.email)}`).then((r) => r.json());
    expect(meta2).toEqual({ metadata: { edu: { mode: "cram", setId: set.body.id } } });

  });

  // Skipped: classes are enterprise-only (Arad, 2026-10-17).
  test.skip("a class policy locks the study-mode chip", async ({ appPage: page, account }, info) => {
    await newChat(page);
    // A class whose teacher fixed Socratic: the chip is locked with the reason.
    const cls = await apiAs<{ id: string }>(page, "POST", "/v1/edu/classes", { name: "Period 5 Chemistry", policy: { tutorMode: "socratic" } });
    expect(cls.status).toBe(201);
    await page.goto(`/app?class=${cls.body.id}`);
    const locked = page.getByTestId("study-mode");
    await expect(locked).toHaveAttribute("data-locked", "true");
    await expect(locked).toContainText("Socratic");
    await locked.focus();
    await expect(page.getByTestId("study-mode-tooltip")).toContainText("Your teacher set Socratic mode for Period 5 Chemistry.");
    await snap(page, "study-mode-locked", info);
    await page.getByLabel("Message Vixi").fill("What is the answer to 3?");
    await page.keyboard.press("Enter");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    const meta3 = await fetch(`${API}/__mock/edu/last-chat-metadata?email=${encodeURIComponent(account.email)}`).then((r) => r.json());
    expect(meta3).toEqual({ metadata: { edu: { mode: "socratic", classId: cls.body.id } } });
  });

  test("composer + menu: attach files and use phone camera", async ({ appPage: page }, info) => {
    await newChat(page);
    await page.getByTestId("composer-plus").click();
    if (isMobile(info)) {
      // A touch screen is the camera itself (composer.tsx): Files, Photos and Take a photo apart; no QR hand-off to a phone.
      await expect(page.getByRole("menuitem", { name: /^Files/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /^Photos and images/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /^Take a photo/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /Use phone camera/ })).toHaveCount(0);
    } else {
      // One picker for files and photos on a computer ("Attach files" became "Files and photos…").
      await expect(page.getByRole("menuitem", { name: /^Files and photos/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /Use phone camera/ })).toBeVisible();
    }
    await snap(page, "plus-menu", info);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: /^Files/ })).toHaveCount(0);
  });

  test("conversation menu → Export as PDF shows the transcript with math", async ({ appPage: page }, info) => {
    await page.addInitScript(() => { (window as unknown as { __printed: number }).__printed = 0; window.print = () => { (window as unknown as { __printed: number }).__printed++; }; });
    await newChat(page);
    await send(page, "graph y = a sin(bx) please");
    await page.getByTestId("conversation-menu").click();
    await page.getByTestId("export-pdf").click();
    await expect(page).toHaveURL(/\/app\/learn\/print\/chat\/[^?]+\?print=1/);
    const view = page.getByTestId("chat-print");
    await expect(view.getByTestId("transcript").locator("> li")).toHaveCount(2);
    await expect(view.getByTestId("transcript")).toContainText("graph y = a sin(bx) please");
    await expect(view.locator(".katex").first()).toBeVisible();
    await expect(view.getByTestId("graph")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBeGreaterThan(0);
    await snap(page, "print", info, { fullPage: true });
  });
});
