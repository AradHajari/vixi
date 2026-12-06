// Subagent tree, a chat per helper, helper asks on every screen (docs/SWARM.md §14, docs/handoffs/subagent-tree/ui.md §10)
// on the integrated UI (chat.tsx ChatComposer + TeamDock + MemberLayer + PinnedAsks, chat/team/*, chat/swarm/*) against the
// mock-api swarm scripts (packages/mock-api/src/swarm.ts):
//   "deep helpers"     a 5-level tree (root + helpers down to aria-level 6) with queued, running and done helpers
//   "helper approval"  helpers "repo" (depth 1, "Get the repo ready for the release") and "notes" (depth 1); "clean"
//                      (depth 2, "Clear the old build output", under repo) asks to run `rm -rf ./dist` and waits
// Both projects: desktop (the tree docks under the composer, a helper's chat zooms out of its row) and Pixel 7 (one
// "Vixi · n helpers" summary row opens the tree in a bottom sheet, a helper's chat pushes in), plus a dark pass on each.
// Evidence: <TEAM_EVIDENCE or docs/handoffs/subagent-tree/evidence/ui/web-e2e>/<step>-<project>-<theme>.png.
import { evidenceDir } from "./evidence";
import type { Browser, Locator, Page, Request, TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, expect, fillHeld, isMobile, newContext, readyComposer, test } from "./fixtures";

const EVIDENCE = process.env.TEAM_EVIDENCE
  || evidenceDir("team", join(dirname(fileURLToPath(import.meta.url)), "../../../docs/handoffs/subagent-tree/evidence/ui/web-e2e"));
const TREE = { name: "Vixi and its helpers" };   // the crumbs of a helper's chat
// The tree itself (docked and in the phone sheet) is named "Helpers" since the tray redesign (4660c5ce3, dock.label).
const HELPERS = { name: "Helpers", exact: true };
const PARENT = "Get the repo ready for the release";
const CLEAN = "Clear the old build output";
const NOTES = "Draft the release notes from the merged PRs";
const TRIP = "Plan a week in Japan for two";
const COMMAND = "rm -rf ./dist";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const assistant = (page: Page) => page.locator('li[data-role="assistant"]');

type Theme = "light" | "dark";
/** `<step>-<project>-<theme>.png`, plus a check that the page never scrolls sideways (logged; the review lists it). */
async function snap(page: Page, step: string, info: TestInfo, theme: Theme = "light") {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
  await page.screenshot({ path: join(EVIDENCE, `${step}-${info.project.name}-${theme}.png`) });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (over > 0) info.annotations.push({ type: "layout", description: `${step}: page scrolls sideways by ${over}px` });
}

/* ---------------- chat ---------------- */

async function newChat(page: Page) {
  await page.goto("/app");
  await readyComposer(page);
}
/** Sends from the main chat; returns the chat's session id once the URL has it. */
async function send(page: Page, text: string) {
  await page.getByLabel("Message Vixi").fill(text);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/[?&]s=/, { timeout: REPLY_TIMEOUT });
  return new URL(page.url()).searchParams.get("s")!;
}
/** `?helper=<runId>:<memberId>` of the helper chat on screen. */
function helperKey(page: Page) {
  const key = decodeURIComponent(new URL(page.url()).searchParams.get("helper") ?? "");
  const i = key.indexOf(":");
  return { runId: key.slice(0, i), memberId: key.slice(i + 1) };
}

/* ---------------- the tree ---------------- */

const sheetOf = (page: Page) => page.getByRole("dialog").filter({ has: page.getByRole("tree", HELPERS) });
/**
 * The helper tree: docked under the composer on desktop (capped at ~22 % of the viewport, then "{n} more"; `all` opens
 * the rest, which are otherwise hidden from layout and the accessibility tree); on phones the summary row
 * ("Vixi · 2 helpers · 2 working") opens the whole tree in a sheet.
 */
async function openTree(page: Page, info: TestInfo, { all = true }: { all?: boolean } = {}): Promise<Locator> {
  if (!isMobile(info)) {
    const dock = page.getByTestId("team-tree");
    const tree = dock.getByRole("tree", HELPERS);
    await expect(tree).toBeVisible({ timeout: REPLY_TIMEOUT });
    const more = dock.getByTestId("team-show-all");
    if (all && (await more.isVisible()) && /\bmore\b/.test(await more.innerText())) {
      await more.click();
      await expect(dock).toHaveAttribute("data-all", "true");
    }
    return tree;
  }
  const sheet = sheetOf(page);
  if (!(await sheet.isVisible())) {
    const summary = page.getByTestId("team-summary").getByRole("button", { name: /\bhelpers?\b/ });
    await expect(summary).toBeVisible({ timeout: REPLY_TIMEOUT });
    await expect(summary).toHaveAttribute("aria-haspopup", "dialog");
    await summary.click();
  }
  const tree = sheet.getByRole("tree", HELPERS);
  await expect(tree).toBeVisible();
  return tree;
}
async function closeTree(page: Page, info: TestInfo) {
  const sheet = sheetOf(page);
  if (isMobile(info) && (await sheet.isVisible())) {
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
}
/** A helper's treeitem. Its accessible name is its own row's text, never its subtree's: the state mark's word first
 *  ("Done", "Working", ...; the root has no mark), then the name, then "·" and what it does now. Anchored at the start,
 *  since the root's activity line is the run title (here the same words as a helper's goal). */
const STATE_WORD = "(?:Waiting to start|Working|Waiting|Done|Didn’t finish|Stopped|Interrupted)";
const row = (tree: Locator, name: string) => tree.getByRole("treeitem", { name: new RegExp(`^(?:${STATE_WORD} )?${esc(name)}(·|\\s|$)`) }).first();
/** The row of that treeitem itself (a parent's li also holds its children's rows). */
const ownRow = (item: Locator) => item.getByTestId("team-row").first();
const rowStatus = (item: Locator) => ownRow(item).getAttribute("data-s");
/** A row's status with every branch expanded first (an ended branch folds away, visibility:hidden), or null when absent. */
async function shownStatus(tree: Locator, name: string): Promise<string | null> {
  await expandAll(tree);
  const item = row(tree, name);
  return (await item.count()) ? rowStatus(item) : null;
}
/** Opens every folded row whose own row is on screen (its parents open, not past the dock's cap), outermost first. */
async function expandAll(tree: Locator) {
  for (let i = 0; i < 12; i++) {
    const key = await tree.evaluate((root) => {
      const items = [...root.querySelectorAll<HTMLElement>('[role="treeitem"][aria-expanded="false"]')];
      const shown = items.find((el) => {
        if (el.hidden) return false;
        for (let p = el.parentElement?.closest<HTMLElement>('[role="treeitem"]'); p; p = p.parentElement?.closest<HTMLElement>('[role="treeitem"]') ?? null) {
          if (p.getAttribute("aria-expanded") === "false" || p.hidden) return false;
        }
        return true;
      });
      return shown?.dataset.key ?? null;
    });
    if (!key) return;
    const item = tree.locator(`[role="treeitem"][data-key="${key}"]`);
    await item.locator("[data-tm-chev]").first().click();
    await expect(item).toHaveAttribute("aria-expanded", "true");
  }
}
/** The deepest aria-level on screen: rows past the dock's cap and rows inside a folded parent do not count. */
const deepestLevel = (tree: Locator) => tree.evaluate((root) => {
  const levels = [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter((el) => {
    for (let p: HTMLElement | null = el; p; p = p.parentElement?.closest<HTMLElement>('[role="treeitem"]') ?? null) {
      if (p.hidden || (p !== el && p.getAttribute("aria-expanded") === "false")) return false;
    }
    return true;
  }).map((el) => Number(el.getAttribute("aria-level") || 0));
  return Math.max(0, ...levels);
});

/* ---------------- a helper's chat ---------------- */

const layer = (page: Page) => page.getByTestId("member-layer");
/** Opens the folded parents of a row (finished subtrees start closed), outermost first, by their chevrons. */
async function revealRow(tree: Locator, item: Locator) {
  const closed = await item.evaluate((el) => {
    const out: string[] = [];
    for (let p = el.parentElement?.closest<HTMLElement>('[role="treeitem"]'); p; p = p.parentElement?.closest<HTMLElement>('[role="treeitem"]') ?? null) {
      if (p.getAttribute("aria-expanded") === "false") out.unshift(p.dataset.key ?? "");
    }
    return out;
  });
  for (const key of closed) {
    const parent = tree.locator(`[role="treeitem"][data-key="${key}"]`);
    await parent.locator("[data-tm-chev]").first().click();
    await expect(parent).toHaveAttribute("aria-expanded", "true");
  }
}
/** Opens a helper's chat from the tree (phones: the sheet closes and the chat pushes in); its run and member from the URL. */
async function openHelper(page: Page, info: TestInfo, name: string) {
  const tree = await openTree(page, info);
  const item = row(tree, name);
  // Rows of an ended branch are folded away (out of the accessibility tree) until their parent opens.
  await expect.poll(async () => { await expandAll(tree); return item.count(); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThan(0);
  await revealRow(tree, item);
  await expect(ownRow(item)).toBeVisible();
  await ownRow(item).click();
  await expect(page).toHaveURL(/[?&]helper=run_[0-9a-f]+(:|%3A)/);
  await expect(layer(page)).toHaveAttribute("aria-label", name);
  await expect(layer(page)).toHaveAttribute("data-state", "open");
  await expect(layer(page).getByTestId("member-chat")).toBeVisible();
  if (isMobile(info)) await expect(sheetOf(page)).toBeHidden();
  return helperKey(page);
}
/** The composer while a helper's chat is open: "Message <helper>…" (names over 28 characters are cut at a word). */
const helperComposer = (page: Page, name: string) => page.getByPlaceholder(new RegExp(`^Message ${esc(name.length > 28 ? name.slice(0, 16) : name)}`));
/**
 * One level up from a helper's chat, the way each platform offers it: the header's back chevron on phones ("Back to
 * <parent>" / "Back to Vixi"); the parent's crumb on desktop, where the chevron is not shown.
 */
async function goUp(page: Page, info: TestInfo, parent: string) {
  const head = layer(page).getByTestId("member-head");
  if (isMobile(info)) {
    const back = head.getByTestId("member-back");
    await expect(back).toHaveAttribute("aria-label", parent === "Vixi" ? "Back to Vixi" : `Back to ${parent}`);
    await back.click();
  } else {
    await expect(head.getByTestId("member-back")).toBeHidden();
    await head.getByTestId("crumb").filter({ hasText: new RegExp(`^${esc(parent)}$`) }).click();
  }
}
/** Back to the main chat; the root composer talks to Vixi again. */
async function expectRoot(page: Page) {
  await expect(page).not.toHaveURL(/[?&]helper=/);
  await expect(layer(page)).toHaveCount(0);
  await expect(page.getByLabel("Message Vixi")).toHaveAttribute("placeholder", /^(?!Message Clear|Message Get)/);
  await expect(page.getByTestId("composer-target")).toHaveCount(0);
}

/* ---------------- asks ---------------- */

const ASK = '[data-testid="approval-card"], [data-testid="helper-approval-card"]';
/** The helper's approval card in a scope while it waits (root chat: the live turn's card or the run's; pinned: the
 *  compact one). It names the asker in words ("From Clear the old build output"). */
const askCard = (scope: Page | Locator) => scope.locator(ASK).filter({ hasText: CLEAN }).first();
/** One ask by its request id, waiting or answered. Since dec84252d an answered ask is one quiet line ("Denied ·
 *  Recursive delete") that no longer names the asker, so after the answer the card is found by its id, not its text. */
const byAsk = (scope: Page | Locator, rid: string) =>
  scope.locator(`[data-testid="approval-card"][data-ask="${rid}"], [data-testid="helper-approval-card"][data-ask="${rid}"]`).first();
/** The waiting card in a scope, then the same card by id (so it is still found once answered). */
async function pendingAsk(scope: Page | Locator, rid?: string) {
  const card = askCard(scope);
  await expect(card).toBeVisible({ timeout: REPLY_TIMEOUT });
  await expect(card).toHaveAttribute("data-state", "pending");
  const id = (await card.getAttribute("data-ask"))!;
  if (rid) expect(id).toBe(rid);
  return byAsk(scope, id);
}
const askResult = (card: Locator) => card.locator('[data-testid="approval-result"], [data-testid="helper-approval-result"]');
/** An allowed ask (dec84252d: "answered asks fold away"): the card turns into its "Allowed once" line, then that line
 *  closes away (the step it allowed is in the transcript). The root chat's own card says "approved", a helper card
 *  "allowed"; the line stays mounted, folded (.ask-done-fold data-open=false, inert). */
async function expectAllowedHere(card: Locator) {
  // In the asker's own chat the list of its asks drops the answered one, so the line can also be gone entirely.
  await expect.poll(async () => (await stateOrGone(card)), { timeout: REPLY_TIMEOUT })
    .toMatch(/^(allowed|approved|gone)$/);
  await expect(card.getByRole("button", { name: /^(Allow once|Deny)$/ })).toHaveCount(0);
  // Then the line closes away: folded (data-open=false) or unmounted.
  await expect.poll(() => card.evaluateAll((els) => {
    const el = els[0];
    return el ? el.closest(".ask-done-fold")?.getAttribute("data-open") ?? "no-fold" : "gone";
  }), { timeout: 10_000 }).toMatch(/^(false|gone)$/);
}
/** The card's data-state now, or "gone" when it is not in the page (read once, no waiting). */
const stateOrGone = (card: Locator) => card.evaluateAll((els) => els[0]?.getAttribute("data-state") ?? "gone");
/** A denied ask stays as its line: "Denied", no buttons. */
async function expectDenied(card: Locator, timeout = 10_000) {
  await expect(card).toHaveAttribute("data-state", "denied", { timeout });
  await expect(askResult(card)).toHaveText("Denied");
  await expect(card.getByRole("button", { name: /^(Allow once|Deny)$/ })).toHaveCount(0);
}
/** Answered on the other screen: this screen's card says so and keeps the line (or, if this screen saw the Allow land
 *  as its own, folds away like an allowed one). Either way no button is left. */
async function expectAnsweredElsewhere(card: Locator) {
  // A view that mounts after the Allow (the main chat re-read on Back) draws an allowed ask as nothing at all.
  await expect.poll(async () => (await stateOrGone(card)), { timeout: REPLY_TIMEOUT })
    .toMatch(/^(allowed|approved|elsewhere|gone)$/);
  await expect(card.getByRole("button", { name: /^(Allow once|Deny)$/ })).toHaveCount(0);
  if ((await stateOrGone(card)) === "elsewhere") await expect(askResult(card)).toHaveText("Answered on another screen");
}
const pinned = (page: Page) => page.getByTestId("pinned-asks");
const isAnswer = (r: Request, choice: RegExp) =>
  r.method() === "POST" && /\/(hermes-cloud\/swarm\/runs\/[^/]+\/approvals|v1\/runs\/[^/]+\/approval)$/.test(new URL(r.url()).pathname) && choice.test(r.postData() ?? "");
/** The root chat's ask: shown once (the live turn's card and the run card's list never both show it). */
async function rootAsk(page: Page) {
  const card = await pendingAsk(page.locator("ol.ct-thread").first());
  await expect(card).toContainText(COMMAND);
  const rid = (await card.getAttribute("data-ask"))!;
  expect(rid).toMatch(/^[0-9a-f]{32}$/);
  await expect(page.locator(`[data-ask="${rid}"]`)).toHaveCount(1);
  return { card, rid };
}

/** The same person on a second screen (a separate browser context), on the same chat. */
async function secondScreen(browser: Browser, info: TestInfo, creds: { email: string; password: string }, sid: string) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const p2 = await context.newPage();
  await signInAgain(p2, creds);
  await p2.goto(`/app?s=${encodeURIComponent(sid)}`);
  return { context, page: p2 };
}
/**
 * Signs a second screen in. Under load WebKit can hydrate the form seconds late and clear a field already filled (even
 * after the click, so nothing is sent): sign in again until the app opens (the instance already runs, so it opens within
 * seconds once the sign-in went through).
 */
async function signInAgain(p2: Page, creds: { email: string; password: string }) {
  await p2.goto("/signin");
  await expect(async () => {
    if (new URL(p2.url()).pathname.startsWith("/signin")) {
      await fillHeld(p2, [["Email", creds.email], ["Password", creds.password]]);
      await p2.getByRole("button", { name: "Sign in", exact: true }).click();
    }
    await expect(p2.getByLabel("Message Vixi")).toBeVisible({ timeout: 30_000 });
  }).toPass({ timeout: BOOT_TIMEOUT });
}

/** Every test leaves its run settled: a root turn still going (helpers waiting on an ask) is stopped from the main chat. */
let lastSession: string | null = null;

test.describe("helper tree, helper chats and helper asks (team)", () => {
  test.skip(!MOCK, "drives the mock-api swarm scripts (deep helpers, helper approval)");
  test.describe.configure({ timeout: 150_000 });
  // A click on something that never becomes actionable fails in 15 s instead of holding the worker.
  test.use({ actionTimeout: 15_000 });
  test.beforeEach(() => { lastSession = null; });
  test.afterEach(async ({ appPage: page }) => {
    if (!lastSession || page.isClosed()) return;
    await page.goto(`/app?s=${encodeURIComponent(lastSession)}`).catch(() => undefined);
    const stop = page.getByTestId("send").and(page.locator('[data-mode="stop"]'));
    if (await stop.isVisible({ timeout: 2_000 }).catch(() => false)) await stop.click().catch(() => undefined);
  });

  test("deep helpers: the tree renders and updates live, 4+ helper levels, roles and levels", async ({ appPage: page }, info) => {
    await newChat(page);
    lastSession = await send(page, "Plan my trip with deep helpers");
    if (!isMobile(info)) {
      // The dock keeps to ~22 % of the viewport: the rest wait behind "{n} more" (hidden, not just scrolled away).
      const more = page.getByTestId("team-tree").getByTestId("team-show-all");
      await expect(more).toHaveText(/^\d+ more$/, { timeout: REPLY_TIMEOUT });
      await snap(page, "tree-capped", info);
    }
    const tree = await openTree(page, info);
    const trip = row(tree, TRIP);
    await expect(trip).toBeVisible({ timeout: REPLY_TIMEOUT });
    const before = `${await rowStatus(trip)}|${await ownRow(trip).innerText()}`;
    // While they work, the subtrees open by themselves: root (1) + at least 4 helper levels on screen at once (a ~3 s
    // window of the scripted run, so this is checked first, every 100 ms).
    await expect.poll(() => deepestLevel(tree), { timeout: REPLY_TIMEOUT, intervals: [100] }).toBeGreaterThanOrEqual(5);
    await snap(page, "tree-deep-live", info);
    // The tray is a plain tree since dec84252d ("no chevrons"): every helper at every depth shows, nothing folds, so no
    // row has a toggle (aria-expanded) or a chevron.
    await expect(trip).not.toHaveAttribute("aria-expanded", /.*/);
    await expect(tree.locator('[role="treeitem"][aria-expanded]')).toHaveCount(0);
    await expect(tree.locator("[data-tm-chev]")).toHaveCount(0);
    await expect(trip).toHaveAttribute("aria-level", "2");
    const root = row(tree, "Vixi");
    await expect(root).toHaveAttribute("aria-level", "1");
    await expect(root).not.toHaveAttribute("aria-expanded", /.*/); // the root is always open: no toggle
    await expect(root).toHaveAttribute("aria-current", "page");   // the main chat is on screen
    // Live: the row's status or activity changes without a reload.
    await expect.poll(async () => `${await rowStatus(trip)}|${await ownRow(trip).innerText()}`, { timeout: REPLY_TIMEOUT }).not.toBe(before);
    // Once it is all done the finished subtrees stay as they are (the tray no longer folds them, dec84252d): the
    // whole depth is still on screen with nothing to open, and the rows read Done.
    await expect.poll(() => rowStatus(trip), { timeout: 60_000 }).toBe("done");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    await expect(trip).not.toHaveAttribute("aria-expanded", /.*/);
    expect(await deepestLevel(tree)).toBeGreaterThanOrEqual(5);
    await expect(tree.locator('[role="treeitem"][aria-expanded]')).toHaveCount(0);
    await snap(page, "tree-deep-done", info);
    await closeTree(page, info);
    // Reopen: the chat is read again from saved history and the helpers tray is still there (not empty).
    await page.reload();
    const again = await openTree(page, info);
    await expect(row(again, TRIP)).toBeVisible({ timeout: REPLY_TIMEOUT });
    await snap(page, "tree-after-reload", info);
  });

  test("helper approval: open the depth-2 helper's chat (URL, placeholder, chip, crumbs, current row), Back returns to Vixi", async ({ appPage: page }, info) => {
    await newChat(page);
    lastSession = await send(page, "Get the release ready (helper approval)");
    const tree = await openTree(page, info);
    await expect(row(tree, CLEAN)).toHaveAttribute("aria-level", "3", { timeout: REPLY_TIMEOUT });
    // The parent's helpers show under it (the tray never folds, so no aria-expanded): the asker's row is on screen.
    await expect(ownRow(row(tree, CLEAN))).toBeVisible();
    await expect(row(tree, PARENT)).not.toHaveAttribute("aria-expanded", /.*/);
    await snap(page, "tree-approval", info);
    await closeTree(page, info);

    const { runId, memberId } = await openHelper(page, info, CLEAN);
    expect(runId).toMatch(/^run_[0-9a-f]{12}$/);
    expect(memberId).toBe("clean");
    // Who am I talking to: the placeholder, the "To …" chip under the input, the header's place in the tree.
    await expect(helperComposer(page, CLEAN)).toBeVisible();
    await expect(page.getByTestId("composer-target")).toHaveText(`To ${CLEAN}`);
    const head = layer(page).getByTestId("member-head");
    if (isMobile(info)) {
      await expect(head.locator(".mc-head-name")).toHaveText(CLEAN);
      await expect(head.locator(".mc-head-parent")).toHaveText(PARENT);
      await expect(head.getByTestId("member-back")).toHaveAttribute("aria-label", `Back to ${PARENT}`);
    } else {
      const crumbs = head.getByRole("navigation", TREE);
      await expect(crumbs).toBeVisible();
      await expect(crumbs.getByTestId("crumb")).toHaveText(["Vixi", PARENT]);
      await expect(crumbs.getByTestId("crumb-current")).toHaveText(CLEAN);
      // The dock marks the chat on screen.
      const dock = page.getByTestId("team-tree").getByRole("tree", HELPERS);
      await expect(row(dock, CLEAN)).toHaveAttribute("aria-current", "page");
      await expect(row(dock, "Vixi")).not.toHaveAttribute("aria-current", /.*/);
    }
    await expect(layer(page).getByTestId("task-note")).toContainText(CLEAN);
    await expect(layer(page).getByTestId("member-status")).toHaveText(/Needs you|Waiting/);   // waiting for the person: "Needs you", like its row
    await snap(page, "helper-chat", info);

    // Browser Back returns to the main chat.
    await page.goBack();
    await expectRoot(page);
    // One level up from a depth-2 helper: its parent's chat; from a top helper: back to Vixi.
    await openHelper(page, info, CLEAN);
    await goUp(page, info, PARENT);
    await expect(layer(page)).toHaveAttribute("aria-label", PARENT);
    await expect(page).toHaveURL(/helper=run_[0-9a-f]+(:|%3A)repo\b/);
    // A name over 28 characters is cut at a word in the chip; the whole name is its title.
    await expect(page.getByTestId("composer-target")).toHaveText(/^To Get the repo ready for the…$/);
    await expect(page.getByTestId("composer-target")).toHaveAttribute("title", PARENT);
    await snap(page, "helper-chat-parent", info);
    await goUp(page, info, "Vixi");
    await expectRoot(page);
    // The "To …" chip's × goes straight back to Vixi from any depth.
    await openHelper(page, info, CLEAN);
    await page.getByTestId("composer-target").getByRole("button", { name: "Back to Vixi" }).click();
    await expectRoot(page);
    // Settle the ask so nothing waits after the test.
    const { card } = await rootAsk(page);
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await expectDenied(card);
  });

  test("steer from the helper's chat goes to THAT helper only, says Delivered, and its next step follows the note", async ({ appPage: page }, info) => {
    await newChat(page);
    lastSession = await send(page, "Steer test: helper approval");
    const { card } = await rootAsk(page);
    const { runId, memberId } = await openHelper(page, info, CLEAN);
    const steers: string[] = [];
    const rootSends: string[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() !== "POST") return;
      if (/\/swarm\/runs\/[^/]+\/members\/[^/]+\/steer$/.test(path)) steers.push(path);
      if (/\/v1\/runs\/[^/]+\/steer$|\/chat\/stream$|\/sessions\/[^/]+\/messages$/.test(path)) rootSends.push(path);
    });
    const note = "Keep the dist/.gitkeep file";
    const box = helperComposer(page, CLEAN);
    const [req, res] = await Promise.all([
      page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/hermes-cloud/swarm/runs/${runId}/members/${memberId}/steer`)),
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/members/${memberId}/steer`)),
      (async () => { await box.fill(note); await box.press("Enter"); })(),
    ]);
    expect(req.postDataJSON()).toEqual({ text: note });
    expect(await res.json()).toMatchObject({ ok: true, live: true, delivered: true });
    await expect(page.getByText("Delivered", { exact: true })).toBeVisible();
    await expect(box).toHaveValue("");
    await expect(layer(page).getByText(note).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
    await snap(page, "steer-delivered", info);
    expect(steers).toEqual([new URL(req.url()).pathname]);
    expect(rootSends).toEqual([]);

    // The main chat got nothing: no bubble with the note there.
    await page.goBack();
    await expectRoot(page);
    await expect(page.locator('li[data-role="user"]').filter({ hasText: note })).toHaveCount(0);
    // Let it go on (Allow in the main chat): the helper's next step follows the note, and its summary says so.
    await card.getByRole("button", { name: "Allow once" }).click();
    await expectAllowedHere(card);
    await openHelper(page, info, CLEAN);
    await expect(layer(page).getByText(/Following your note|I followed your note/).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
    await snap(page, "steer-followed", info);
    expect(steers).toHaveLength(1);
    expect(rootSends).toEqual([]);
  });

  test("the depth-2 approval shows in the root chat, inline in its parent's chat and on a second screen; approving on one resolves it everywhere", async ({ appPage: page, account, browser }, info) => {
    await newChat(page);
    const sid = lastSession = await send(page, "Everywhere: helper approval");
    const { card: rootCard, rid } = await rootAsk(page);
    // Who asks, in words (dec84252d: "helper asks say who in words"; the "Vixi › … › asker" path line is gone): the
    // asker's name, a button that opens its chat.
    await expect(rootCard.getByTestId("ask-from")).toContainText(`From ${CLEAN}`);
    await expect(rootCard.getByTestId("ask-from").getByRole("button", { name: new RegExp(esc(CLEAN)) })).toBeVisible();
    await snap(page, "ask-root", info);

    const second = await secondScreen(browser, info, account, sid);
    try {
      const card2 = await pendingAsk(second.page.locator("ol.ct-thread").first(), rid);
      await snap(second.page, "ask-second-screen", info);

      // In the asker's parent's chat it is inline in its thread too (its own helper's ask), answerable there, not pinned.
      await openHelper(page, info, PARENT);
      const inParent = await pendingAsk(layer(page).getByTestId("member-asks"), rid);
      await expect(inParent.getByRole("button", { name: "Allow once" })).toBeEnabled();
      await expect(pinned(page)).toHaveCount(0);
      await snap(page, "ask-inline-parent-chat", info);

      // In the asker's own chat it is inline at the end of its thread (and not pinned: it is this chat's own ask).
      await openHelper(page, info, CLEAN);
      // In its own chat the card does not say who asks (it is this chat), so it is found by its id.
      const inline = byAsk(layer(page), rid);
      await expect(inline).toBeVisible({ timeout: REPLY_TIMEOUT });
      await expect(inline).toHaveAttribute("data-state", "pending");
      await expect(pinned(page)).toHaveCount(0);
      // The card itself is the wait now: no separate "Waiting for your OK" line under it (member-chat.tsx shows WaitLine
      // only while nothing is asked), and the header badge says "Needs you".
      await expect(layer(page).getByTestId("member-status")).toHaveText("Needs you");
      await expect(layer(page).getByTestId("member-wait")).toHaveCount(0);
      await snap(page, "ask-inline-own-chat", info);

      // Approve on the second screen.
      await Promise.all([
        second.page.waitForRequest((r) => isAnswer(r, /"(once|approve|allow)"/)),
        card2.getByRole("button", { name: "Allow once" }).click(),
      ]);
      await expectAllowedHere(card2);
      // The inline card on the first screen turns into how it ended, in place, with no button left.
      await expectAnsweredElsewhere(inline);
      await snap(page, "ask-resolved-inline", info);
      // Back in the main chat: resolved there too, and Vixi finishes.
      await page.goBack();
      await expectRoot(page);
      await expectAnsweredElsewhere(rootCard);
      await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
      await expect(assistant(page).last()).toContainText("after you allowed it");
      await snap(page, "ask-resolved-root", info);
      await snap(second.page, "ask-resolved-second-screen", info);
    } finally {
      await second.context.close();
    }
  });

  test("deny from the pinned card in another helper's chat: Denied everywhere, the helper reports it did not run it", async ({ appPage: page }, info) => {
    await newChat(page);
    lastSession = await send(page, "Deny test: helper approval");
    const { card: rootCard } = await rootAsk(page);
    await openHelper(page, info, NOTES);
    const pin = await pendingAsk(pinned(page), await rootCard.getAttribute("data-ask") ?? undefined);
    await Promise.all([
      page.waitForRequest((r) => isAnswer(r, /"deny"/)),
      pin.getByRole("button", { name: "Deny", exact: true }).click(),
    ]);
    await expectDenied(pin);
    await snap(page, "deny-pinned", info);
    await page.goBack();
    await expectRoot(page);
    await expectDenied(rootCard, REPLY_TIMEOUT);
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    await expect(assistant(page).last()).toContainText("You said no");
    const tree = await openTree(page, info);
    await expect.poll(() => shownStatus(tree, CLEAN), { timeout: REPLY_TIMEOUT }).toBe("done");
    await snap(page, "deny-done-tree", info);
    await closeTree(page, info);
    await openHelper(page, info, CLEAN);
    await expect(layer(page).getByText(/did not delete \.\/dist because you said no/).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
    await snap(page, "deny-helper-chat", info);
  });

  test("stop from a helper's chat stops that helper and its own helpers only (POST …/members/<mid>/stop)", async ({ appPage: page }, info) => {
    await newChat(page);
    lastSession = await send(page, "Stop test: helper approval");
    await rootAsk(page);
    const { runId, memberId } = await openHelper(page, info, PARENT);
    expect(memberId).toBe("repo");
    const runStops: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && /\/(swarm\/runs\/[^/]+|v1\/runs\/[^/]+)\/stop$/.test(new URL(r.url()).pathname)) runStops.push(r.url()); });
    const [req, res] = await Promise.all([
      page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/hermes-cloud/swarm/runs/${runId}/members/${memberId}/stop`)),
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/members/${memberId}/stop`)),
      layer(page).getByRole("button", { name: `Stop ${PARENT}` }).click(),
    ]);
    expect(req).toBeTruthy();
    expect((await res.json()).members?.sort()).toEqual(["clean", "repo"]);
    expect(runStops).toEqual([]);
    await expect(layer(page).getByTestId("member-status")).toHaveText(/Stopped/, { timeout: REPLY_TIMEOUT });
    await expect(layer(page).getByTestId("member-stop")).toHaveCount(0);
    await snap(page, "stop-helper-chat", info);
    const tree = await openTree(page, info);
    await expect.poll(() => shownStatus(tree, PARENT), { timeout: REPLY_TIMEOUT }).toBe("stopped");
    await expect.poll(() => shownStatus(tree, CLEAN), { timeout: REPLY_TIMEOUT }).toBe("stopped");
    // The other helper goes on and finishes.
    await expect.poll(() => shownStatus(tree, NOTES), { timeout: 60_000 }).toBe("done");
    await snap(page, "stop-tree", info);
    await closeTree(page, info);
  });

  test("approve inline in the asker's own chat: the second screen's card in the parent's chat and the root chat show it answered", async ({ appPage: page, account, browser }, info) => {
    await newChat(page);
    const sid = lastSession = await send(page, "Inline: helper approval");
    const { card: rootCard, rid } = await rootAsk(page);
    const second = await secondScreen(browser, info, account, sid);
    try {
      // The second screen sits in the asker's parent's chat: the ask is inline there (its own helper's ask).
      await pendingAsk(second.page.locator("ol.ct-thread").first(), rid);
      await openHelper(second.page, info, PARENT);
      const pin2 = await pendingAsk(layer(second.page).getByTestId("member-asks"), rid);
      // This screen answers inline, in the asker's own chat.
      await openHelper(page, info, CLEAN);
      const inline = byAsk(layer(page), rid);
      await expect(inline).toBeVisible({ timeout: REPLY_TIMEOUT });
      await expect(inline).toHaveAttribute("data-state", "pending");
      await Promise.all([
        page.waitForRequest((r) => isAnswer(r, /"once"/)),
        inline.getByRole("button", { name: "Allow once" }).click(),
      ]);
      await expectAllowedHere(inline);
      await snap(page, "ask-approved-inline", info);
      // The other screen's card in the parent's chat says so in place.
      await expectAnsweredElsewhere(pin2);
      await snap(second.page, "ask-resolved-parent-chat-second-screen", info);
      await expect(pinned(second.page)).toHaveCount(0);
      // The helper goes on; back in the main chat the card reads how it ended.
      await expect(layer(page).getByText(/Check \.\/dist is gone|Cleared \.\/dist/).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
      await page.goBack();
      await expectRoot(page);
      // This screen allowed it: the main chat's copy of the ask has closed away too (or reads answered), no button left.
      await expectAnsweredElsewhere(rootCard);
      await expect(assistant(page).last()).toContainText("after you allowed it", { timeout: 60_000 });
    } finally {
      await second.context.close();
    }
  });

  test("dark: the tree with a waiting ask, the root ask, the helper chats (inline in the parent's) and the pinned card", async ({ appPage: page }, info) => {
    // The shared account's context may hold an explicit theme from another spec: follow the OS for this pass, then restore.
    await page.goto("/app");
    const theme = await page.evaluate(() => { const v = localStorage.getItem("hermes:theme"); localStorage.setItem("hermes:theme", "system"); return v; });
    try {
      await page.emulateMedia({ colorScheme: "dark" });
      await newChat(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      lastSession = await send(page, "Dark pass: helper approval");
      const { card } = await rootAsk(page);
      const tree = await openTree(page, info);
      // The asking row is tinted and says what it needs in its phrase (the "Needs you" badge left the rows in 4660c5ce3):
      // its state mark reads Waiting and the phrase "Needs your OK".
      await expect(ownRow(row(tree, CLEAN))).toHaveAttribute("data-needs", "true");
      await expect(ownRow(row(tree, CLEAN)).locator(".tm-act")).toHaveText("Needs your OK");
      await expect(row(tree, CLEAN)).toHaveAccessibleName(new RegExp(`^Waiting ${esc(CLEAN)}`));
      await snap(page, "tree-needs", info, "dark");
      await closeTree(page, info);
      // Phones: the summary row says it first ("Needs you. 3 helpers · 1 working"; no "Vixi ·" lead row since 4660c5ce3).
      if (isMobile(info)) await expect(page.getByTestId("team-summary").getByRole("button")).toHaveAttribute("aria-label", /^Needs you\. \d+ helpers\b/);
      await card.scrollIntoViewIfNeeded();
      await snap(page, "ask-root", info, "dark");
      await openHelper(page, info, CLEAN);
      await snap(page, "helper-chat", info, "dark");
      await openHelper(page, info, PARENT);
      await expect(askCard(layer(page).getByTestId("member-asks"))).toBeVisible();
      await snap(page, "ask-inline-parent-chat", info, "dark");
      // Pinned above the composer in a chat it is not under (a sibling's).
      await openHelper(page, info, NOTES);
      const pin = await pendingAsk(pinned(page), await card.getAttribute("data-ask") ?? undefined);
      await snap(page, "ask-pinned-helper-chat", info, "dark");
      await pin.getByRole("button", { name: "Deny", exact: true }).click();
      await expectDenied(pin);
      await snap(page, "deny-pinned", info, "dark");
    } finally {
      await page.evaluate((v) => { if (v === null) localStorage.removeItem("hermes:theme"); else localStorage.setItem("hermes:theme", v); }, theme).catch(() => undefined);
      await page.emulateMedia({ colorScheme: null });
    }
  });
});

// ------------------------------------------------------------------------------------------------ LIVE (local stack)
// The same flows on the FULL local stack (scripts/dev, E2E_BASE_URL=http://s<n>.localhost:<front port>): real instances run
// real 3-level trees whose every agent follows a `[[mock:steps ...]]` script of the mock model (infra/dev/mock-model.mjs,
// evals/swarm/tree_local.py). A helper's goal is "<title>\n<script>", so the tree shows the same names as the mock-api
// scripts. Pro through the fake processor (paid plans nest helpers: depth 2), chats in "manual" approval mode, the mock
// released through POST /__mock/signal. Evidence: E2E_TEAM_EVIDENCE (default docs/handoffs/subagent-tree/evidence/ui/live)
// as <state>-<w>x<h>-<theme>.png. Run: TEAM_E2E=1 E2E_BASE_URL=http://s9.localhost:27000 playwright test e2e/team.spec.ts
import { mkdirSync as liveMkdir, writeFileSync as liveWrite } from "node:fs";
import { dirname as liveDirname, join as liveJoin } from "node:path";
import { fileURLToPath as liveFileUrl } from "node:url";
import { LIVE, apiAs, sleepInstance } from "./fixtures";
/** The open chat's session id (the `s` query param), for the LIVE stack's API calls. */
const sessionId = (page: Page) => new URL(page.url()).searchParams.get("s")!;

const LIVE_TREE = LIVE && !MOCK;
const LIVE_EVIDENCE = process.env.E2E_TEAM_EVIDENCE
  ?? liveJoin(liveDirname(liveFileUrl(import.meta.url)), "../../../docs/handoffs/subagent-tree/evidence/ui/live");
/** The slot's mock model: front port 18000+1000n -> mock 18401+1000n (scripts/dev), or E2E_MOCK_MODEL_URL. */
const MOCK_MODEL = process.env.E2E_MOCK_MODEL_URL ?? (() => {
  const port = Number(new URL(process.env.E2E_BASE_URL || "http://127.0.0.1").port || 80);
  const slot = port >= 19000 ? Math.floor((port - 18000) / 1000) : 0;
  return `http://127.0.0.1:${18401 + 1000 * slot}`;
})();
const NOTES_LIVE = "Draft the release notes from the merged PRs";
const CHECK_LIVE = "Check the changelog links";

type Step = Record<string, unknown>;
const mSteps = (...s: Step[]) => `[[mock:steps ${JSON.stringify(s)}]]`;
/** A helper's goal: its title (the row's name) on the first line, its script after. */
const goal = (title: string, ...s: Step[]) => `${title}\n${mSteps(...s)}`;
const mDelegate = (...goals: string[]): Step => ({ tool: "delegate_task", input: { tasks: goals.map((g) => ({ goal: g })) } });
/** Works (one `sleep 1` per step) until `until` is signalled, then answers. */
const mLoop = (name: string, tag: string, until: string, n = 240): Step[] =>
  [{ tool: "terminal", input: { command: `sleep 1; echo ${name}-TICK-{{i}}-${tag}` }, repeat: n, until }, { text: `${name} finished (${tag})` }];

async function mockSignal(...keys: string[]) {
  for (const key of keys) {
    await fetch(`${MOCK_MODEL}/__mock/signal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) }).catch(() => undefined);
  }
}

/** An instance call through the edge (`/u/...`) as the signed-in browser user. */
async function edgeAs<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ method, path, body }) => {
    const rt = await (await fetch("/config.json")).json();
    const tokens: string | undefined = await new Promise((resolve) => {
      const req = indexedDB.open("hermes", 1);
      req.onsuccess = () => {
        try {
          const g = req.result.transaction("kv", "readonly").objectStore("kv").get("hermes.tokens");
          g.onsuccess = () => resolve(g.result as string | undefined);
          g.onerror = () => resolve(undefined);
        } catch { resolve(undefined); }
      };
      req.onerror = () => resolve(undefined);
    });
    const tok = tokens ? (JSON.parse(tokens) as { accessToken: string }).accessToken : "";
    const r = await fetch(`${rt.edgeUrl}/u${path}`, {
      method, headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let parsed: unknown = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, body: parsed };
  }, { method, path, body }) as Promise<{ status: number; body: T }>;
}

interface LiveMember { id: string; goal?: string; status?: string; depth?: number; parent_id?: string; tool_count?: number; summary?: string }
async function liveRun(page: Page, runId: string) {
  return (await edgeAs<{ members?: LiveMember[]; approvals?: unknown[] }>(page, "GET", `/hermes-cloud/swarm/runs/${runId}`)).body ?? {};
}
async function liveMember(page: Page, runId: string, title: string): Promise<LiveMember | undefined> {
  const r = await liveRun(page, runId);
  return (r.members ?? []).filter((m) => String(m.goal ?? "").startsWith(title)).sort((a, b) => (b.depth ?? 0) - (a.depth ?? 0))[0];
}
async function liveTranscript(page: Page, runId: string, memberId: string) {
  const r = await edgeAs<{ messages?: unknown[] }>(page, "GET", `/hermes-cloud/swarm/members/${encodeURIComponent(memberId)}/transcript?run=${encodeURIComponent(runId)}`);
  return JSON.stringify(r.body?.messages ?? []);
}

/** Pro through the fake processor, then a restart so the instance boots with the paid depth, then one plain turn. */
const liveReady = new Set<string>();
async function livePro(page: Page, email: string) {
  if (liveReady.has(email)) return;
  await page.goto("/config.json");
  const setup = await apiAs<{ setupIntentId?: string }>(page, "POST", "/v1/payment-methods/setup", { surface: "web", usage: "off_session" });
  const sync = await apiAs(page, "POST", "/v1/payment-methods/sync", { setupIntentId: setup.body?.setupIntentId, fakeCard: "visa" });
  const sub = await apiAs(page, "POST", "/v1/billing/subscribe", { plan: "pro", interval: "month", acceptNoTrial: true });
  expect(sub.status, `Pro (fake processor): ${JSON.stringify({ setup: setup.status, sync: sync.status, sub })}`).toBeLessThan(300);
  // Restart off the app (no app polling a sleeping instance), back on once the instance and its swarm routes answer.
  await sleepInstance(page);
  await apiAs(page, "POST", "/v1/instance/wake", {});
  await expect.poll(async () => (await apiAs<{ status?: string }>(page, "GET", "/v1/instance")).body?.status, { timeout: BOOT_TIMEOUT }).toBe("running");
  await expect.poll(async () => (await edgeAs(page, "GET", "/hermes-cloud/swarm/asks")).status, { timeout: BOOT_TIMEOUT }).toBe(200);
  for (let i = 0; i < 4; i++) {
    await newChat(page);
    await send(page, `warm up ${i}`);
    const last = assistant(page).last();
    await expect(last).toHaveAttribute("data-status", /done|failed|error|stopped/, { timeout: BOOT_TIMEOUT });
    if ((await last.getAttribute("data-status")) === "done" && /Echo: warm up/.test(await last.innerText())) break;
  }
  liveReady.add(email);
}
/** Sends the root script, puts the new chat in manual approval mode; returns the chat id. */
async function liveStart(page: Page, script: string) {
  // The chat exists only once the message is sent, so its mode is set right after; the root's first step waits for it.
  // The instance reads a chat's approval state at most every 5 s (hermes_plugin/approvals.py `_TTL`) and a mode change
  // does not expire that copy, so the run starts once a copy read before the change is stale too: without that, a
  // helper's command could run on the old mode (it did in WebKit, where the send and the PUT are slower).
  const ready = `mode-${Math.random().toString(36).slice(2, 10)}`;
  expect(script.startsWith("[[mock:steps [{"), "a root script from mSteps").toBe(true);
  const held = script.replace("[[mock:steps [{", `[[mock:steps [{"wait":"${ready}","timeout_ms":60000,`);
  await newChat(page);
  const t0 = Date.now();
  await send(page, `Get the release ready with helpers\n${held}`);
  const sid = sessionId(page);
  const mode = await edgeAs(page, "PUT", `/hermes-cloud/sessions/${encodeURIComponent(sid)}/approval-mode`, { mode: "manual" });
  expect(mode.status, `approval mode: ${JSON.stringify(mode.body)}`).toBeLessThan(300);
  await page.waitForTimeout(Math.max(0, t0 + 5_500 - Date.now()));
  await mockSignal(ready);
  return sid;
}
/** `<state>-<w>x<h>-<theme>.png` into the live evidence dir. */
async function liveShot(page: Page, state: string, theme: "light" | "dark" = "light") {
  mkdirOnce();
  // Settled: no finite animation (layer push, crossfade, scroll) still running; spinners and sheens loop forever.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity), null, { timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(250);
  const v = page.viewportSize() ?? { width: 0, height: 0 };
  await page.screenshot({ path: liveJoin(LIVE_EVIDENCE, `${state}-${v.width}x${v.height}-${theme}.png`) });
}
let madeDir = false;
const mkdirOnce = () => { if (!madeDir) { liveMkdir(LIVE_EVIDENCE, { recursive: true }); madeDir = true; } };
/** One account socket frame about helpers: its event type, whose (member_id), the `<NAME>-TICK-<n>` steps it carries. */
interface LiveFrame { at: number; kind: string; type?: string; member?: string; ticks?: string[]; delta?: number; request?: string }
/** The account socket's swarm/approval frames (what reaches every screen), for the report. */
function liveFrames(page: Page) {
  const seen: LiveFrame[] = [];
  page.on("websocket", (ws) => ws.on("framereceived", (f) => {
    const s = typeof f.payload === "string" ? f.payload : f.payload.toString("utf8");
    if (!/swarm\.|approval\.|subagent\./.test(s)) return;
    const ticks = [...new Set(s.match(/[A-Z]+-TICK-\d+/g) ?? [])];
    try {
      const o = JSON.parse(s) as { kind?: string; body?: { requestId?: string; ask?: { request_id?: string }; event?: { type?: string; member_id?: string; delta?: unknown; request_id?: string } } };
      const ev = o.body?.event;
      const request = ev?.request_id ?? o.body?.requestId ?? o.body?.ask?.request_id;
      seen.push({
        at: Date.now(), kind: String(o.kind ?? "?"), type: ev?.type, ...(ev?.member_id ? { member: ev.member_id } : {}),
        ...(ticks.length ? { ticks } : {}), ...(typeof ev?.delta === "string" ? { delta: ev.delta.length } : {}), ...(request ? { request } : {}),
      });
    } catch { seen.push({ at: Date.now(), kind: "unparsed" }); }
  }));
  return seen;
}
/** The helper routes the page called: watch leases (§14.3), transcript reads (with or without the `after` cursor), and
 * the `<NAME>-TICK-<n>` steps any swarm run snapshot (GET runs) carried, to tell what fed the tree. */
interface LiveNet {
  watch: { at: number; method: string; status: number; member: string; body?: unknown }[];
  transcripts: { at: number; after: boolean; status: number; member: string }[];
  snapTicks: { at: number; ticks: string[] }[];
}
function liveNet(page: Page): LiveNet {
  const n: LiveNet = { watch: [], transcripts: [], snapTicks: [] };
  page.on("response", async (r) => {
    const u = new URL(r.url());
    const at = Date.now();
    const w = u.pathname.match(/\/swarm\/runs\/[^/]+\/members\/([^/]+)\/watch$/);
    if (w) {
      let body: unknown;
      try { body = await r.json(); } catch { /* no body */ }
      n.watch.push({ at, method: r.request().method(), status: r.status(), member: decodeURIComponent(w[1]!), body });
      return;
    }
    const tr = u.pathname.match(/\/swarm\/members\/([^/]+)\/transcript$/);
    if (tr) { n.transcripts.push({ at, after: u.searchParams.has("after"), status: r.status(), member: decodeURIComponent(tr[1]!) }); return; }
    if (r.request().method() === "GET" && /\/swarm\/runs(\/[^/]+)?$/.test(u.pathname)) {
      try {
        const ticks = [...new Set((await r.text()).match(/[A-Z]+-TICK-\d+/g) ?? [])];
        if (ticks.length) n.snapTicks.push({ at, ticks });
      } catch { /* body gone */ }
    }
  });
  return n;
}
/**
 * In the page, before any app script: drops every `swarm.run` event from the chat event streams (SSE), so a tree that
 * still moves is moved by `subagent.*`. Counts what it dropped in `window.__vixiDropped`.
 */
function dropSwarmRunSse() {
  const w = window as unknown as { __vixiDropped: number; fetch: typeof fetch };
  w.__vixiDropped = 0;
  const orig = w.fetch.bind(window);
  w.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await orig(...args);
    if (!(res.headers.get("content-type") ?? "").includes("text/event-stream") || !res.body) return res;
    const dec = new TextDecoder(), enc = new TextEncoder();
    let buf = "";
    const out = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        buf += dec.decode(chunk, { stream: true });
        for (let m = buf.match(/\r?\n\r?\n/); m && m.index !== undefined; m = buf.match(/\r?\n\r?\n/)) {
          const block = buf.slice(0, m.index);
          buf = buf.slice(m.index + m[0].length);
          if (/^event: ?swarm\.run\s*$/m.test(block) || /"type": ?"swarm\.run"/.test(block)) { w.__vixiDropped++; continue; }
          ctl.enqueue(enc.encode(`${block}\n\n`));
        }
      },
      flush(ctl) { if (buf) ctl.enqueue(enc.encode(buf)); },
    }));
    return new Response(out, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}
/**
 * Where a steer's bubble sits against the step and the words the helper wrote after it (document order), and whether the
 * turn holding those words is the element marked on an earlier call (`mark`: tag it now; else compare with the tag).
 */
async function steerOrder(scope: Locator, steer: string, step: string, text: string, mark: boolean) {
  return scope.evaluate((root, [steer, step, text, mark]) => {
    const find = (sel: string, needle: string) => [...root.querySelectorAll<HTMLElement>(sel)].find((e) => (e.textContent ?? "").includes(needle as string)) ?? null;
    const bubble = find('[data-testid="steer-bubble"]', steer as string);
    const has = (e: Element) => (e.textContent ?? "").includes(step as string);
    const stepEl = [...root.querySelectorAll<HTMLElement>('[data-role="assistant"] *')].find((e) => has(e) && ![...e.children].some(has)) ?? null;
    const turn = find('[data-role="assistant"]', text as string);
    const after = (a: Element | null, b: Element | null) => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    let sameTurn: boolean | null = null;
    if (turn && mark) turn.setAttribute("data-e2e-steer-turn", "1");
    else if (turn) sameTurn = turn.getAttribute("data-e2e-steer-turn") === "1";
    return { bubble: !!bubble, step: !!stepEl, turn: !!turn, steerBeforeStep: after(bubble, stepEl), steerBeforeText: after(bubble, turn), sameTurn };
  }, [steer, step, text, mark] as const);
}
/** A row's own text each time it changes, for `ms`. */
async function liveSample(item: Locator, ms: number) {
  const out: { at: number; text: string }[] = [];
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    const text = await ownRow(item).innerText().catch(() => "");
    if (text !== last) { out.push({ at: Date.now(), text }); last = text; }
    await item.page().waitForTimeout(120);
  }
  return out;
}
/** The open chat's run state on the instance (`waiting_for_approval` while a helper's card waits after the turn ended). */
async function liveRunState(page: Page, sid: string) {
  return (await edgeAs<{ runState?: string }>(page, "GET", `/hermes-cloud/sessions/${encodeURIComponent(sid)}/state`)).body?.runState;
}
/** The sidebar row of the open chat (desktop: the sidebar is on screen). */
const liveSideRow = (page: Page) => page.locator('.side-chat[aria-current="true"]');
function liveLog(info: TestInfo, name: string, data: unknown) {
  mkdirOnce();
  liveWrite(liveJoin(LIVE_EVIDENCE, `${name}-${info.project.name}.json`), JSON.stringify(data, null, 2));
}
/** An approval card for the helper's command: the root chat's card (approval-card) or the helper chat's own (helper-approval-card). */
const liveAsk = (scope: Page | Locator) => scope.locator('[data-testid="approval-card"], [data-testid="helper-approval-card"]').filter({ hasText: COMMAND }).first();
const LIVE_RESULT = '[data-testid="approval-result"], [data-testid="helper-approval-result"]';
/** Scrolls to a card a reload may still be mounting again (the stored turn first, then the followed live turn). */
async function scrollToSettled(loc: Locator) {
  await expect(async () => { await loc.scrollIntoViewIfNeeded({ timeout: 2_000 }); }).toPass({ timeout: 30_000 });
}
/** {@link openHelper} with every branch expanded first (a finished parent folds its helpers away). */
async function liveOpen(page: Page, info: TestInfo, name: string) {
  const tree = await liveTree(page, info);
  const item = row(tree, name);
  await expect.poll(async () => { await expandAll(tree); return item.count(); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThan(0);
  await expect(item).toBeVisible();
  await ownRow(item).click();
  await expect(page).toHaveURL(/[?&]helper=run_[0-9a-f]+(:|%3A)/);
  await expect(page.getByRole("region", { name }).first()).toBeVisible();
  return helperKey(page);
}
/** {@link openTree}, on desktop the dock's tree only (a finished run card shows a second, inline tree of the same name). */
async function liveTree(page: Page, info: TestInfo): Promise<Locator> {
  if (isMobile(info)) return openTree(page, info);
  const tree = page.getByTestId("team-tree").getByRole("tree", HELPERS);
  await expect(tree).toBeVisible({ timeout: REPLY_TIMEOUT });
  return tree;
}
/** {@link secondScreen} with its socket frames recorded from the first one. */
async function liveSecond(browser: Browser, info: TestInfo, creds: { email: string; password: string }, sid: string) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const p2 = await context.newPage();
  const frames = liveFrames(p2);
  await signInAgain(p2, creds);
  await p2.goto(`/app?s=${encodeURIComponent(sid)}`);
  return { context, page: p2, frames };
}
/** 404s the app may meet on this stack: none since the instance serves the helper watch route (docs/SWARM.md §14.3). */
const LIVE_KNOWN_404: RegExp[] = [];
/** A long answer streamed word by word (mock `stream_ms`), so a watching screen sees it arrive. */
const LIVE_WORDS = "I kept dist/.gitkeep as you asked, cleared everything else from the old build, checked that no script in the repo still points at the removed folders, and left a short note in the changelog so the next release starts from a clean tree.";
const live404 = new WeakMap<Page, string[]>();
const liveTag = (info: TestInfo) => `${info.project.name.slice(0, 1)}${Math.random().toString(36).slice(2, 7)}`;
const liveTheme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme") === "dark" ? "dark" as const : "light" as const);

test.describe("LIVE: helper tree on the local stack (mock model)", () => {
  test.skip(!process.env.TEAM_E2E, "run with TEAM_E2E=1");
  test.skip(!LIVE_TREE, "needs the local stack: E2E_BASE_URL=http://s<n>.localhost:<port> (mock model + fake payments)");
  test.describe.configure({ timeout: 420_000 });
  // A 404 is allowed in the console only on a known server gap (checked by URL after each test).
  test.use({ allowConsole: [/status of 404 \(Not Found\)/] });
  test.beforeEach(async ({ appPage: page, account }) => {
    const seen: string[] = [];
    live404.set(page, seen);
    page.on("response", (r) => { if (r.status() === 404) seen.push(`${r.request().method()} ${new URL(r.url()).pathname}`); });
    await livePro(page, account.email);
  });
  test.afterEach(async ({ appPage: page }, info) => {
    const seen = live404.get(page) ?? [];
    liveLog(info, `http-404-${info.title.slice(0, 8).replace(/\W+/g, "")}`, seen);
    expect(seen.filter((x) => !LIVE_KNOWN_404.some((re) => re.test(x.split(" ")[1] ?? ""))), "404s other than the known server gaps").toEqual([]);
  });

  test("(a)(b)(c) live tree, a depth-2 helper's chat, steer that helper only", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { clean: `clean-${t}`, notes: `notes-${t}`, root: `root-${t}` };
    const frames = liveFrames(page);
    const net = liveNet(page);
    const times: Record<string, number> = {};
    const t0 = Date.now();
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN, ...mLoop("CLEAN", t, keys.clean))), { text: `Repo ready (${t})` }), goal(NOTES_LIVE, ...mLoop("NOTES", t, keys.notes))),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      // (a) the tree: Vixi > parent > depth-2 helper, sibling at depth 1, rows change live.
      const tree = await liveTree(page, info);
      await expect(row(tree, "Vixi")).toHaveAttribute("aria-level", "1");
      await expect(row(tree, PARENT)).toHaveAttribute("aria-level", "2", { timeout: REPLY_TIMEOUT });
      await expect(row(tree, NOTES_LIVE)).toHaveAttribute("aria-level", "2", { timeout: REPLY_TIMEOUT });
      await expect.poll(async () => { await expandAll(tree); return deepestLevel(tree); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThanOrEqual(3);
      const clean = row(tree, CLEAN);
      await expect(clean).toHaveAttribute("aria-level", "3");
      times.depth2RowMs = Date.now() - t0;
      const before = await ownRow(clean).innerText();
      await liveShot(page, "tree-live", await liveTheme(page));
      await expect.poll(async () => ownRow(clean).innerText(), { timeout: 30_000 }).not.toBe(before);
      await expect.poll(() => rowStatus(clean)).toBe("running");
      // (a) what moved the row: each CLEAN-TICK-<n> it showed, first seen at `at`, against the frames and snapshots before it.
      const samples = await liveSample(clean, 8000);
      const firstAt = new Map<string, number>();
      for (const x of samples) { const tick = x.text.match(/CLEAN-TICK-\d+/)?.[0]; if (tick && !firstAt.has(tick)) firstAt.set(tick, x.at); }
      const proof = [...firstAt].map(([tick, at]) => ({
        tick, at: at - t0,
        subagent: frames.filter((f) => f.at <= at && f.type?.startsWith("subagent.") && f.ticks?.includes(tick)).map((f) => f.type),
        swarmRun: frames.some((f) => f.at <= at && !f.type?.startsWith("subagent.") && f.ticks?.includes(tick)),
        snapshot: net.snapTicks.some((x) => x.at <= at && x.ticks.includes(tick)),
      }));
      const types = [...new Set(frames.map((f) => f.type).filter(Boolean))];
      liveLog(info, "tree-subagent-proof", { samples: samples.map((x) => ({ at: x.at - t0, text: x.text })), proof, frameTypes: types,
        swarmRunFrames: frames.filter((f) => f.type === "swarm.run").length, subagentToolFrames: frames.filter((f) => f.type === "subagent.tool").length });
      expect(types).toEqual(expect.arrayContaining(["subagent.start", "subagent.tool", "subagent.tool_done"]));
      await closeTree(page, info);

      // (b) the depth-2 helper's chat: transcript + new steps arriving without a reload.
      const tOpen = Date.now();
      const { runId, memberId } = await liveOpen(page, info, CLEAN);
      expect(runId).toMatch(/^run_[0-9a-f]{12}$/);
      await expect(helperComposer(page, CLEAN)).toBeVisible();
      // (b) the open chat watches this helper (§14.3 lease) and reads its transcript with the `after` cursor.
      await expect.poll(() => net.watch.find((w) => w.method === "POST" && w.member === memberId)?.status, { timeout: 15_000 }).toBe(200);
      times.watchMs = net.watch.find((w) => w.method === "POST" && w.member === memberId)!.at - tOpen;
      expect(net.watch.find((w) => w.method === "POST" && w.member === memberId)?.body).toMatchObject({ ok: true, ttl_s: 20 });
      await expect.poll(() => net.transcripts.filter((x) => x.member === memberId && x.after && x.status === 200).length, { timeout: 20_000 }).toBeGreaterThan(0);
      const ticks = async () => ((await layer(page).innerText()).match(new RegExp(`CLEAN-TICK-\\d+-${t}`, "g")) ?? []).length;
      await expect.poll(ticks, { timeout: 30_000 }).toBeGreaterThan(0);
      const n0 = await ticks();
      await liveShot(page, "helper-chat-depth2", await liveTheme(page));
      await expect.poll(ticks, { timeout: 30_000 }).toBeGreaterThan(n0);

      // (c) steer from the helper's chat: only THIS helper, delivered, its script changes.
      const steers: string[] = [];
      const rootSends: string[] = [];
      page.on("request", (r) => {
        const path = new URL(r.url()).pathname;
        if (r.method() !== "POST") return;
        if (/\/swarm\/runs\/[^/]+\/members\/[^/]+\/steer$/.test(path)) steers.push(path);
        if (/\/v1\/runs\/[^/]+\/steer$|\/chat\/stream$|\/sessions\/[^/]+\/messages$/.test(path)) rootSends.push(path);
      });
      const note = `Keep the dist/.gitkeep file ${mSteps({ tool: "terminal", input: { command: `echo FOLLOWING-NOTE-${t}` } }, { text: `Following your note (${t}). ${LIVE_WORDS}`, stream_ms: 220 })}`;
      const box = helperComposer(page, CLEAN);
      const [req, res] = await Promise.all([
        page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/hermes-cloud/swarm/runs/${runId}/members/${memberId}/steer`)),
        page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/members/${memberId}/steer`)),
        (async () => { await box.fill(note); await box.press("Enter"); })(),
      ]);
      expect(req.postDataJSON()).toEqual({ text: note });
      const reply = await res.json();
      liveLog(info, "steer-reply", { status: res.status(), reply });
      expect(reply).toMatchObject({ ok: true, live: true, delivered: true });
      expect(steers).toEqual([new URL(req.url()).pathname]);
      expect(rootSends).toEqual([]);
      await expect(layer(page).getByText("Keep the dist/.gitkeep file").first()).toBeVisible();
      await liveShot(page, "helper-steer-sent", await liveTheme(page));
      // (b) live text: the answer streams in (subagent.text while watched) and shows before the helper is done.
      const tSteer = Date.now();
      await expect.poll(() => frames.filter((f) => f.type === "subagent.text" && f.member === memberId).length, { timeout: REPLY_TIMEOUT }).toBeGreaterThan(0);
      times.firstTextFrameMs = Date.now() - tSteer;
      await expect(layer(page).getByText(`Following your note (${t})`).first()).toBeVisible({ timeout: 10_000 });
      const shownAt = Date.now();
      const statusWhileStreaming = await layer(page).getByTestId("member-status").innerText();
      // Live order is the final order: the step and the words that follow the steer sit UNDER its bubble while they
      // stream, in the very turn that stays there when it settles (marked now, the same element after Done).
      // (The steer bubble itself carries the mock script, words included: wait for them in the helper's own turn.)
      let live = await steerOrder(layer(page), "Keep the dist/.gitkeep file", `FOLLOWING-NOTE-${t}`, `Following your note (${t})`, true);
      await expect.poll(async () => (live = await steerOrder(layer(page), "Keep the dist/.gitkeep file", `FOLLOWING-NOTE-${t}`, `Following your note (${t})`, true)).turn, { timeout: 15_000 }).toBe(true);
      liveLog(info, "steer-order-live", live);
      expect(live, "while streaming: steer bubble, then its step, then its words").toMatchObject({ steerBeforeStep: true, steerBeforeText: true });
      await liveShot(page, "helper-live-text", await liveTheme(page));
      await expect(layer(page).getByTestId("member-status")).toContainText(/Done/i, { timeout: REPLY_TIMEOUT });
      await expect(layer(page).getByTestId("steer-bubble").filter({ hasText: "Keep the dist/.gitkeep file" })).toHaveAttribute("data-state", "sent", { timeout: 15_000 });
      const settled = await steerOrder(layer(page), "Keep the dist/.gitkeep file", `FOLLOWING-NOTE-${t}`, `Following your note (${t})`, false);
      liveLog(info, "steer-order-settled", settled);
      expect(settled, "settled: the same order, the same turn (no re-mount)").toMatchObject({ steerBeforeStep: true, steerBeforeText: true, sameTurn: true });
      const textFrames = frames.filter((f) => f.type === "subagent.text" && f.member === memberId);
      const complete = frames.find((f) => f.type === "subagent.complete" && f.member === memberId);
      times.liveTextShownMs = shownAt - tSteer;
      times.completeMs = (complete?.at ?? Date.now()) - tSteer;
      liveLog(info, "live-text", { textFrames: textFrames.map((f) => ({ at: f.at - tSteer, chars: f.delta })), shownAtMs: shownAt - tSteer,
        completeAtMs: complete ? complete.at - tSteer : null, statusWhileStreaming, watch: net.watch, transcripts: net.transcripts.map((x) => ({ ...x, at: x.at - t0 })) });
      expect(textFrames.length, "subagent.text frames for the watched helper").toBeGreaterThan(1);
      expect(complete === undefined || shownAt < complete.at, "the live text showed before the helper finished").toBe(true);
      await liveShot(page, "helper-steer-followed", await liveTheme(page));
      // Only that helper got it: not its parent, not its sibling (API transcripts), and the sibling keeps working.
      const parent = await liveMember(page, runId, PARENT);
      const notes = await liveMember(page, runId, NOTES_LIVE);
      expect(await liveTranscript(page, runId, memberId)).toContain(`FOLLOWING-NOTE-${t}`);
      for (const other of [parent, notes]) expect(await liveTranscript(page, runId, other!.id)).not.toContain(`FOLLOWING-NOTE-${t}`);
      expect(notes?.status).toBe("running");
      expect(steers).toHaveLength(1);
      // Leaving the chat ends the lease (DELETE watch).
      await page.goBack();
      await expect.poll(() => net.watch.find((w) => w.method === "DELETE" && w.member === memberId)?.status, { timeout: 15_000 }).toBe(200);
      expect(await liveRunState(page, sid)).toMatch(/running/);
    } finally {
      await mockSignal(keys.clean, keys.notes, keys.root);
      liveLog(info, "frames-tree", frames);
      liveLog(info, "times-tree", { ...times, totalMs: Date.now() - t0 });
    }
  });

  test("(a) the tree follows subagent.* alone: every swarm.run dropped on this screen, the depth-2 row still moves and ends", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { clean: `clean-${t}`, root: `root-${t}` };
    const dropped = { ws: 0 };
    const net = liveNet(page);
    await page.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => { if (typeof m === "string" && m.includes('"type":"swarm.run"')) { dropped.ws++; return; } ws.send(m); });
      ws.onMessage((m) => server.send(m));
    });
    await page.addInitScript(dropSwarmRunSse);
    await page.reload();
    const frames = liveFrames(page);
    const t0 = Date.now();
    try {
      await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN, ...mLoop("CLEAN", t, keys.clean))), { text: `Repo ready (${t})` })),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      const tree = await liveTree(page, info);
      await expect.poll(async () => { await expandAll(tree); return deepestLevel(tree); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThanOrEqual(3);
      const clean = row(tree, CLEAN);
      const samples = await liveSample(clean, 6000);
      const ticks = [...new Set(samples.map((x) => x.text.match(/CLEAN-TICK-\d+/)?.[0]).filter(Boolean))] as string[];
      const fromSnapshot = ticks.filter((k) => net.snapTicks.some((x) => x.ticks.includes(k)));
      await liveShot(page, "tree-subagent-only", await liveTheme(page));
      await mockSignal(keys.clean);
      await expect.poll(() => shownStatus(tree, CLEAN), { timeout: REPLY_TIMEOUT }).toBe("done");
      const sse = await page.evaluate(() => (window as unknown as { __vixiDropped?: number }).__vixiDropped ?? 0);
      // (the socket's "websocket" event reports frames as the server sent them, before the route drops them)
      const kept = [...new Set(frames.map((f) => f.type).filter(Boolean))];
      liveLog(info, "tree-subagent-only", { droppedSwarmRun: { ws: dropped.ws, sse }, keptFrameTypes: kept, ticksShown: ticks, fromSnapshot,
        samples: samples.map((x) => ({ at: x.at - t0, text: x.text })), snapshots: net.snapTicks.length });
      expect(dropped.ws + sse, "swarm.run events were dropped").toBeGreaterThan(0);
      expect(ticks.length - fromSnapshot.length, "steps shown that only subagent.* carried").toBeGreaterThanOrEqual(3);
      await closeTree(page, info);
    } finally {
      await mockSignal(keys.clean, keys.root);
    }
  });

  test("(d)(e) the depth-2 approval shows in the root chat, the helper's chat and a second screen; approve on one resolves everywhere", async ({ appPage: page, account, browser }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, root: `root-${t}` };
    const frames = liveFrames(page);
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN,
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          { text: `Cleared the old build after you allowed it (${t})` })), { text: `Repo ready (${t})` })),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready after you allowed it (${t})` }));
      await mockSignal(keys.go);   // after the manual mode is set: the helper runs its rm -rf now and asks
      const rootCard = liveAsk(page);
      await expect(rootCard).toBeVisible({ timeout: REPLY_TIMEOUT });
      await expect(rootCard).toHaveAttribute("data-state", "pending");
      await expect(rootCard.getByTestId("helper-path")).toContainText(CLEAN);
      const rid = await rootCard.getAttribute("data-ask");
      await liveShot(page, "depth2-approval-root", await liveTheme(page));

      const second = await liveSecond(browser, info, account, sid);
      const frames2 = second.frames;
      try {
        const card2 = liveAsk(second.page);
        await expect(card2).toBeVisible({ timeout: REPLY_TIMEOUT });
        if (rid) await expect(card2).toHaveAttribute("data-ask", rid);
        await liveShot(second.page, "depth2-approval-second-screen", await liveTheme(second.page));

        const { runId, memberId } = await liveOpen(page, info, CLEAN);
        const inHelper = liveAsk(layer(page));
        await expect(inHelper).toBeVisible({ timeout: REPLY_TIMEOUT });
        await expect(inHelper).toHaveAttribute("data-state", "pending");
        await liveShot(page, "depth2-approval-helper-chat", await liveTheme(page));

        // Approve on the second screen: it resolves in the open helper chat and in the root chat.
        await Promise.all([
          second.page.waitForRequest((r) => isAnswer(r, /"(once|approve|allow)"/)),
          card2.getByRole("button", { name: "Allow once" }).click(),
        ]);
        await expect(card2.locator(LIVE_RESULT)).toHaveText(/Allowed once/);
        await liveShot(second.page, "depth2-approval-approved-second-screen", await liveTheme(second.page));
        await expect(inHelper.locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        await liveShot(page, "depth2-approval-resolved-helper-chat", await liveTheme(page));
        await expect.poll(async () => liveTranscript(page, runId, memberId), { timeout: REPLY_TIMEOUT }).toContain(`RAN-${t}`);
        await page.goBack();
        await expect(liveAsk(page).locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        await mockSignal(keys.root);
        await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: 60_000 });
        await expect(assistant(page).last()).toContainText("after you allowed it");
        // The answered card stays where it was raised, under the Run card: the final words land BELOW it.
        // (The helper's own chat may still be in the page under the closed layer: find the root turn by its words.)
        const rootTurn = () => page.locator('li[data-role="assistant"]:not([data-testid="member-layer"] *)').filter({ hasText: `Release ready after you allowed it (${t})` }).last();
        const place = () => rootTurn().evaluate((turn, words) => {
          const card = turn.querySelector('[data-testid="approval-card"]');
          const text = [...turn.querySelectorAll("p, li, span, div")].reverse().find((e) => (e.textContent ?? "").includes(words as string) && !e.closest('[data-testid="approval-card"], [data-testid="run-card"]') && !e.querySelector('[data-testid="approval-card"]'));
          const run = turn.querySelector('[data-testid="run-card"]');
          const after = (a: Element | null | undefined, b: Element | null | undefined) => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
          return { card: !!card, text: !!text, runThenCard: run ? after(run, card) : true, cardThenText: after(card, text) };
        }, `Release ready after you allowed it (${t})`);
        const placed = await place();
        liveLog(info, "approval-place", placed);
        expect(placed, "run card, then the answered card, then the final words").toEqual({ card: true, text: true, runThenCard: true, cardThenText: true });
        await liveShot(page, "depth2-approval-resolved-root", await liveTheme(page));
        // A reload (or another device) shows the same: the answered card comes back from the instance's journal
        // (GET sessions/:id/approvals), in its place, reading how it ended.
        await page.reload();
        await expect(rootTurn().locator('[data-testid="approval-card"]').filter({ hasText: COMMAND }).locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        // (the Run card mounts once the reloaded page has read its run: the card is placed under it from then on)
        let reloaded = await place();
        await expect.poll(async () => (reloaded = await place()), { timeout: 30_000 }).toEqual({ card: true, text: true, runThenCard: true, cardThenText: true })
          .catch(() => undefined);
        liveLog(info, "approval-place-reloaded", reloaded);
        expect(reloaded, "after a reload: run card, then the answered card, then the final words").toEqual({ card: true, text: true, runThenCard: true, cardThenText: true });
        await liveShot(page, "depth2-approval-resolved-root-reloaded", await liveTheme(page));
      } finally {
        liveLog(info, "frames-approve-second", frames2);
        await second.context.close();
      }
    } finally {
      await mockSignal(keys.go, keys.root);
      liveLog(info, "frames-approve", frames);
    }
  });

  test("(e) deny a depth-2 helper's approval: the card says Denied and the helper goes on without running it", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, root: `root-${t}` };
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN,
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          { text: `You said no, so the old build stays (${t})` })), { text: `Repo ready (${t})` })),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      await mockSignal(keys.go);
      const card = liveAsk(page);
      await expect(card).toBeVisible({ timeout: REPLY_TIMEOUT });
      await Promise.all([
        page.waitForRequest((r) => isAnswer(r, /"deny"/)),
        card.getByRole("button", { name: "Deny" }).click(),
      ]);
      await expect(card.locator(LIVE_RESULT)).toHaveText("Denied");
      const tree = await liveTree(page, info);
      await expandAll(tree);
      await expect.poll(() => shownStatus(tree, CLEAN), { timeout: REPLY_TIMEOUT }).toBe("done");
      await liveShot(page, "depth2-deny", await liveTheme(page));
      await closeTree(page, info);
      // The finished helper's chat by its deep link (a finished branch folds away in the dock: see the report).
      const runs = await edgeAs<{ runs?: { id: string }[] }>(page, "GET", `/hermes-cloud/swarm/runs?session=${encodeURIComponent(sid)}`);
      const runId = runs.body?.runs?.[0]?.id ?? "";
      const memberId = (await liveMember(page, runId, CLEAN))?.id ?? "";
      await page.goto(`/app?s=${encodeURIComponent(sid)}&helper=${encodeURIComponent(`${runId}:${memberId}`)}`);
      await expect(layer(page)).toBeVisible({ timeout: REPLY_TIMEOUT });
      const tx = await liveTranscript(page, runId, memberId);
      expect(tx).not.toMatch(new RegExp(`"RAN-${t}\\\\n|RAN-${t}\\n`));
      expect(tx.toLowerCase()).toMatch(/denied|blocked|not approved|declined/);
      await expect(layer(page).getByText(`You said no, so the old build stays (${t})`).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
      await liveShot(page, "depth2-deny-helper-chat", await liveTheme(page));
    } finally {
      await mockSignal(keys.go, keys.root);
    }
  });

  test("(h) role-prompt goals read as short names; the depth-1 parent's chat shows its depth-2 helper's card (answered there, settled everywhere, back after a reload) and the steer to it", async ({ appPage: page, account, browser }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, after: `after-${t}`, root: `root-${t}` };
    // The prod run (2026-11-19): the model wrote both goals as role prompts, so every label read "You are …".
    const LEAD = "Lead the cleanup", TIDY = "Tidy scratch folders";
    const leadGoal = (...s: Step[]) => `You are the helper named "${LEAD}". Do NOT do the cleanup work yourself.\n${mSteps(...s)}`;
    const tidyGoal = (...s: Step[]) => `You are "${TIDY}". Use the terminal, one command at a time.\n${mSteps(...s)}`;
    const noRole = async (texts: string[], what: string) => {
      const bad = texts.map((x) => x.trim()).filter((x) => /^you\s+are\b/i.test(x));
      expect(bad, `${what}: no name starts with "You are"`).toEqual([]);
    };
    const times: Record<string, number> = {};
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(leadGoal(mDelegate(tidyGoal(
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          ...mLoop("TIDY", t, keys.after))), { text: `Repo ready (${t})` })),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      await mockSignal(keys.go);
      // Names: the tree shows the task names (Vixi > Lead the cleanup > Tidy scratch folders), never the role prompt.
      const rootCard = liveAsk(page);
      await expect(rootCard).toBeVisible({ timeout: REPLY_TIMEOUT });
      await expect(rootCard.getByTestId("helper-path")).toContainText(TIDY);
      await noRole(await rootCard.getByTestId("helper-path").locator("bdi, button, span").allInnerTexts(), "root card path");
      const rid = (await rootCard.getAttribute("data-ask"))!;
      const tree = await liveTree(page, info);
      await expect(row(tree, LEAD)).toHaveAttribute("aria-level", "2", { timeout: REPLY_TIMEOUT });
      await expect.poll(async () => { await expandAll(tree); return row(tree, TIDY).count(); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThan(0);
      await expect(row(tree, TIDY)).toHaveAttribute("aria-level", "3");
      await noRole(await tree.locator(".tm-name").allInnerTexts(), "tree rows");
      await liveShot(page, "names-tree", await liveTheme(page));
      await closeTree(page, info);

      // A second screen in the depth-2 helper's own chat: the same card, waiting.
      const second = await liveSecond(browser, info, account, sid);
      try {
        await liveOpen(second.page, info, TIDY);
        const inTidy = liveAsk(layer(second.page));
        await expect(inTidy).toBeVisible({ timeout: REPLY_TIMEOUT });
        await expect(inTidy).toHaveAttribute("data-state", "pending");
        await expect(helperComposer(second.page, TIDY)).toBeVisible();

        // The depth-1 parent's chat: the depth-2 card inline (not pinned twice), answerable there.
        await liveOpen(page, info, LEAD);
        await expect(helperComposer(page, LEAD)).toBeVisible();
        await noRole(await page.getByTestId("crumb").allInnerTexts(), "crumbs");
        const inLead = layer(page).getByTestId("member-asks").locator(`[data-ask="${rid}"]`);
        await expect(inLead).toBeVisible({ timeout: REPLY_TIMEOUT });
        await expect(inLead).toHaveAttribute("data-state", "pending");
        await expect(inLead.getByTestId("helper-path")).toContainText(TIDY);
        await expect(page.getByTestId("pinned-asks").locator(`[data-ask="${rid}"]`)).toHaveCount(0);
        await liveShot(page, "depth1-chat-child-ask", await liveTheme(page));
        const tTap = Date.now();
        await Promise.all([
          page.waitForRequest((r) => isAnswer(r, /"(once|approve|allow)"/)),
          inLead.getByRole("button", { name: "Allow once" }).click(),
        ]);
        await expect(inLead.locator(LIVE_RESULT)).toHaveText("Allowed once");
        await expect(inTidy.locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        times.settledInDepth2ChatMs = Date.now() - tTap;
        await liveShot(page, "depth1-chat-child-ask-allowed", await liveTheme(page));
        await liveShot(second.page, "depth2-chat-settled-from-depth1", await liveTheme(second.page));
        // The main chat under it: the same card, settled.
        await page.goBack();
        await expectRoot(page);
        const rootCard2 = liveAsk(page);
        await expect(rootCard2).toHaveAttribute("data-ask", rid);
        await expect(rootCard2.locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        await rootCard2.scrollIntoViewIfNeeded();
        await liveShot(page, "root-settled-from-depth1", await liveTheme(page));
        // Back in the parent's chat (mounted again): the card stays, answered.
        await liveOpen(page, info, LEAD);
        await expect(layer(page).getByTestId("member-asks").locator(`[data-ask="${rid}"]`).locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/, { timeout: REPLY_TIMEOUT });
        // The helper ran it, then works on (ticks) until told otherwise.
        await expect.poll(async () => (await layer(second.page).innerText()).includes(`TIDY-TICK-`), { timeout: REPLY_TIMEOUT }).toBe(true);

        // The steer the person sends the depth-2 helper (from the second screen) shows in its parent's chat too.
        const note = `Keep the dist/.gitkeep file ${mSteps({ tool: "terminal", input: { command: `echo FOLLOWING-NOTE-${t}` } }, { text: `Following your note (${t})` })}`;
        const box = helperComposer(second.page, TIDY);
        await box.fill(note);
        await box.press("Enter");
        const steer = layer(page).getByTestId("child-steer").filter({ hasText: "Keep the dist/.gitkeep file" });
        const tSteer = Date.now();
        await expect(steer).toBeVisible({ timeout: REPLY_TIMEOUT });
        times.steerInParentChatMs = Date.now() - tSteer;
        await expect(steer).toContainText(`To ${TIDY}`);
        await liveShot(page, "depth1-chat-child-steer", await liveTheme(page));
        await expect(layer(second.page).getByText(`Following your note (${t})`).first()).toBeVisible({ timeout: REPLY_TIMEOUT });

        // A reload of the parent's chat: the answered card (root chat's journal) and the steer are still there.
        await page.reload();
        const again = layer(page).getByTestId("member-asks").locator(`[data-ask="${rid}"]`);
        await expect(again.locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/, { timeout: REPLY_TIMEOUT });
        await expect(layer(page).getByTestId("child-steer").filter({ hasText: "Keep the dist/.gitkeep file" })).toBeVisible();
        // The composer names it too, fitted to its width ("Lead t… is done. Go back to Vixi to continue."; the narrowest
        // phones say "This helper already finished."), never with the role prompt.
        await expect.poll(async () => (await page.locator("#composer").getAttribute("placeholder")) ?? "", { timeout: REPLY_TIMEOUT })
          .toMatch(/^(Message )?Lead t|^This helper already finished|^This helper was stopped/);
        await liveShot(page, "depth1-chat-after-reload", await liveTheme(page));

        // The root chat reloaded mid-run (its turn still waits, the helper still works): the same card, settled.
        await page.goto(`/app?s=${encodeURIComponent(sid)}`);
        const rootAgain = page.locator(`[data-testid="approval-card"][data-ask="${rid}"], [data-testid="helper-approval-card"][data-ask="${rid}"]`).first();
        await expect(rootAgain.locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/, { timeout: REPLY_TIMEOUT });
        await scrollToSettled(rootAgain);
        await expect(rootAgain.locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/);
        await liveShot(page, "root-reloaded-midrun", await liveTheme(page));

        // Dark: both helper chats again.
        const theme = await page.evaluate(() => { const v = localStorage.getItem("hermes:theme"); localStorage.setItem("hermes:theme", "system"); return v; });
        try {
          await page.emulateMedia({ colorScheme: "dark" });
          await second.page.evaluate(() => localStorage.setItem("hermes:theme", "system"));
          await second.page.emulateMedia({ colorScheme: "dark" });
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
          await liveOpen(page, info, LEAD);
          await expect(layer(page).getByTestId("member-asks").locator(`[data-ask="${rid}"]`).locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/, { timeout: REPLY_TIMEOUT });
          await layer(page).getByTestId("member-asks").scrollIntoViewIfNeeded();
          await liveShot(page, "depth1-chat-answered-and-steer", "dark");
          await expect(second.page.locator("html")).toHaveAttribute("data-theme", "dark");
          await liveShot(second.page, "depth2-chat-settled", "dark");
        } finally {
          await page.evaluate((v) => { if (v === null) localStorage.removeItem("hermes:theme"); else localStorage.setItem("hermes:theme", v); }, theme);
          await page.emulateMedia({ colorScheme: null });
          await second.page.emulateMedia({ colorScheme: null });
        }
        liveLog(info, "depth1-parent-chat", { times, rid });
      } finally {
        await second.context.close();
      }
    } finally {
      await mockSignal(keys.go, keys.after, keys.root);
    }
  });

  test("(i) the root chat reloaded mid-run keeps the depth-2 helper's answered card (the root turn still running, the helper still working)", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, after: `after-${t}`, root: `root-${t}` };
    const seen: Record<string, unknown>[] = [];
    page.on("response", async (r) => {
      if (!/\/sessions\/[^/]+\/(approvals|state)(\?|$)/.test(r.url())) return;
      seen.push({ at: Date.now(), url: r.url().replace(/^.*\/sessions\//, "sessions/"), status: r.status(), body: await r.json().catch(() => null) });
    });
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(`Lead the cleanup\n${mSteps(mDelegate(`Tidy scratch folders\n${mSteps(
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          ...mLoop("TIDY", t, keys.after))}`), { text: `Repo ready (${t})` })}`),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      await mockSignal(keys.go);
      const card = liveAsk(page);
      await expect(card).toBeVisible({ timeout: REPLY_TIMEOUT });
      const rid = (await card.getAttribute("data-ask"))!;
      await Promise.all([
        page.waitForRequest((r) => isAnswer(r, /"(once|approve|allow)"/)),
        card.getByRole("button", { name: "Allow once" }).click(),
      ]);
      await expect(card.locator(LIVE_RESULT)).toHaveText("Allowed once");
      const again = () => page.locator(`[data-testid="approval-card"][data-ask="${rid}"], [data-testid="helper-approval-card"][data-ask="${rid}"]`).first();
      // Right away, then again once the helper has worked on a while (its steps fill the journal): the root turn still runs.
      for (const [n, wait] of [[1, 2_000], [2, 20_000]] as const) {
        await page.waitForTimeout(wait);
        await page.reload();
        await expect(page.getByText(`Repo ready (${t})`).or(page.getByTestId("run-card")).first()).toBeVisible({ timeout: REPLY_TIMEOUT });
        await expect(again().locator(LIVE_RESULT), `reload ${n}: the answered card is back`).toHaveText(/Allowed once|Answered on another screen/, { timeout: 60_000 });
        await scrollToSettled(again());
        await liveShot(page, `root-midrun-reload-${n}`, await liveTheme(page));
        // It stays once the replay is in and the run goes on.
        await page.waitForTimeout(3_000);
        await expect(again().locator(LIVE_RESULT)).toHaveText(/Allowed once|Answered on another screen/);
      }
      await expect(assistant(page).last()).not.toHaveAttribute("data-status", "done");
    } finally {
      // What a reload read: the journal's cards (chat run, request, how it ended) and /state (the followed run, its replay window).
      const brief = (b: unknown) => {
        const o = (b && typeof b === "object" ? b : {}) as { cards?: { card?: { run_id?: unknown; request_id?: unknown }; answer?: { choice?: unknown; via?: unknown } | null; expired?: unknown }[]; activeRunId?: unknown; lastSeq?: unknown; runStartSeq?: unknown; pendingApprovals?: unknown[] };
        return o.cards ? o.cards.map((c) => ({ run: c.card?.run_id, rid: c.card?.request_id, answer: c.answer ? `${String(c.answer.choice)}/${String(c.answer.via)}` : null, expired: c.expired }))
          : { activeRunId: o.activeRunId, lastSeq: o.lastSeq, runStartSeq: o.runStartSeq, pending: o.pendingApprovals?.length };
      };
      liveLog(info, "root-midrun-reload", seen.map((x) => ({ ...x, body: brief(x.body) })));
      await mockSignal(keys.go, keys.after, keys.root);
    }
  });

  test("(j) a chat opened mid-run on a slow phone and network lands on the latest: the pending card in view, no jump pill, no jump", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, root: `root-${t}` };
    const samples: Record<string, unknown>[] = [];
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(`Lead the cleanup\n${mSteps(mDelegate(`Tidy scratch folders\n${mSteps(
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          { text: `Tidy done (${t})` })}`), { text: `Repo ready (${t})` })}`),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      await mockSignal(keys.go);
      await expect(liveAsk(page)).toBeVisible({ timeout: REPLY_TIMEOUT });
      const rid = (await liveAsk(page).getAttribute("data-ask"))!;
      // A slow phone (Chromium: CPU 6x slower) on a slow network: each of the chat's reads lands late, in another order each time.
      const cdp = info.project.name === "mobile-webkit" ? null : await page.context().newCDPSession(page);
      await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      const orders: Record<string, number>[] = [
        { messages: 2500, runs: 2500, approvals: 600, state: 300, swarm: 1200 },
        { messages: 300, runs: 300, approvals: 2500, state: 1500, swarm: 2500 },
        { messages: 1500, runs: 800, approvals: 2000, state: 2500, swarm: 400 },
      ];
      let delays = orders[0]!;
      await page.route((u) => (u.pathname.includes(`/sessions/${sid}`) && !u.pathname.endsWith("/stream")) || u.pathname.includes("/swarm/"), async (route) => {
        const u = new URL(route.request().url());
        const key = u.pathname.includes("/swarm/") ? "swarm" : (u.pathname.split("/").pop() ?? "");
        await new Promise((r) => setTimeout(r, delays[key] ?? 800));
        await route.continue().catch(() => undefined);
      });
      const view = () => page.evaluate((ask) => {
        const el = document.querySelector<HTMLElement>('[data-testid="messages"]');
        const card = document.querySelector<HTMLElement>(`[data-testid="approval-card"][data-ask="${ask}"], [data-testid="helper-approval-card"][data-ask="${ask}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect(), c = card?.getBoundingClientRect();
        return {
          top: Math.round(el.scrollTop), gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
          // In view: its answer row is (a card taller than a small phone's thread shows its end).
          card: c ? (c.bottom > r.top && c.top < r.bottom && (c.bottom <= r.bottom + 1 || c.top >= r.top - 1) ? "in view" : c.top >= r.bottom - 1 ? "below" : "above") : "none",
          pill: document.querySelector('[data-testid="jump-latest"]')?.getAttribute("data-show") === "true",
        };
      }, rid);
      for (const [n, order] of orders.entries()) {
        delays = order;
        await page.goto("/app");
        await page.goto(`/app?s=${encodeURIComponent(sid)}`);
        const t0 = Date.now();
        // What the person sees while it opens, then once everything is in.
        let last: Awaited<ReturnType<typeof view>> = null;
        while (Date.now() - t0 < 12_000) {
          last = await view().catch(() => null);
          samples.push({ n, ms: Date.now() - t0, ...last });
          await page.waitForTimeout(150);
        }
        expect(last, `open ${n + 1}: at the latest, the waiting card in view, no jump pill`).toMatchObject({ card: "in view", pill: false });
        expect(last!.gap, `open ${n + 1}: scrolled to the end`).toBeLessThanOrEqual(24);
        // While it opened: never stranded off the end (the view pulled up as rows above changed, then back: a jump).
        const seen = samples.filter((x) => x.n === n && typeof x.gap === "number" && (x.top as number) > 0) as { gap: number; ms: number }[];
        expect(Math.max(0, ...seen.map((x) => x.gap)), `open ${n + 1}: off the end at most a row's growth while it opened`).toBeLessThanOrEqual(120);
        await liveShot(page, `open-midrun-slow-${n + 1}`, await liveTheme(page));
      }
    } finally {
      liveLog(info, "open-midrun-slow", samples);
      await mockSignal(keys.go, keys.root);
    }
  });

  test("(f) stop from a helper's chat stops that helper (and its subtree) only", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { clean: `clean-${t}`, check: `check-${t}`, notes: `notes-${t}`, root: `root-${t}` };
    try {
      await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN, ...mLoop("CLEAN", t, keys.clean)), goal(CHECK_LIVE, ...mLoop("CHECK", t, keys.check))), { text: `Repo ready (${t})` }),
          goal(NOTES_LIVE, ...mLoop("NOTES", t, keys.notes))),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      const tree = await liveTree(page, info);
      await expect.poll(async () => { await expandAll(tree); return tree.locator('[data-testid="team-row"][data-s="running"]').count(); }, { timeout: REPLY_TIMEOUT }).toBeGreaterThanOrEqual(3);
      await closeTree(page, info);

      // 1. A depth-2 leaf from its own chat.
      const { runId, memberId } = await liveOpen(page, info, CLEAN);
      const runStops: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/swarm/runs/${runId}/stop`)) runStops.push(r.url()); });
      const [req] = await Promise.all([
        page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/hermes-cloud/swarm/runs/${runId}/members/${memberId}/stop`)),
        layer(page).getByRole("button", { name: `Stop ${CLEAN}` }).first().click(),
      ]);
      expect(req).toBeTruthy();
      expect(runStops).toEqual([]);
      await expect(layer(page).getByTestId("member-status")).toContainText(/Stopped/i, { timeout: REPLY_TIMEOUT });
      await liveShot(page, "helper-stopped-depth2", await liveTheme(page));
      const check0 = (await liveMember(page, runId, CHECK_LIVE))?.tool_count ?? 0;
      await expect.poll(async () => (await liveMember(page, runId, CHECK_LIVE))?.tool_count ?? 0, { timeout: 20_000 }).toBeGreaterThan(check0);
      expect((await liveMember(page, runId, CHECK_LIVE))?.status).toBe("running");

      // 2. Its parent from the parent's chat: the parent and its remaining helper stop; the sibling branch goes on.
      await page.goBack();
      const parentKey = await liveOpen(page, info, PARENT);
      await Promise.all([
        page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/members/${parentKey.memberId}/stop`)),
        layer(page).getByRole("button", { name: `Stop ${PARENT}` }).first().click(),
      ]);
      await expect(layer(page).getByTestId("member-status")).toContainText(/Stopped/i, { timeout: REPLY_TIMEOUT });
      await expect.poll(async () => (await liveMember(page, runId, CHECK_LIVE))?.status, { timeout: 30_000 }).toMatch(/stopped|interrupted/);
      const notes0 = (await liveMember(page, runId, NOTES_LIVE))?.tool_count ?? 0;
      await expect.poll(async () => (await liveMember(page, runId, NOTES_LIVE))?.tool_count ?? 0, { timeout: 20_000 }).toBeGreaterThan(notes0);
      expect(runStops).toEqual([]);
      await page.goBack();
      const tree2 = await liveTree(page, info);
      await expandAll(tree2);
      await expect.poll(() => shownStatus(tree2, CLEAN), { timeout: REPLY_TIMEOUT }).toBe("stopped");
      await expect.poll(() => shownStatus(tree2, PARENT), { timeout: REPLY_TIMEOUT }).toBe("stopped");
      await expect.poll(() => shownStatus(tree2, NOTES_LIVE)).toBe("running");
      await liveShot(page, "tree-stopped-subtree", await liveTheme(page));
      await mockSignal(keys.notes);
      await expect.poll(() => shownStatus(tree2, NOTES_LIVE), { timeout: 60_000 }).toBe("done");
      await closeTree(page, info);
    } finally {
      await mockSignal(keys.clean, keys.check, keys.notes, keys.root);
    }
  });

  /** The root sends its helpers off and ENDS its turn (helpers run in the background); CLEAN then asks for `rm -rf`. */
  const backgroundAsk = (t: string, go: string, after: string) => mSteps(
    mDelegate(goal(PARENT, mDelegate(goal(CLEAN,
      { wait: go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
      { text: `${after} (${t})` })), { text: `Repo ready (${t})` })),
    { text: `I started the helpers (${t})` });

  test("(d)(e) background helper asks after the root turn ended: the chat waits for you everywhere, one answer resolves it everywhere", async ({ appPage: page, account, browser }, info) => {
    const t = liveTag(info);
    const go = `go-${t}`;
    const frames = liveFrames(page);
    const times: Record<string, number> = {};
    try {
      const sid = await liveStart(page, backgroundAsk(t, go, "Cleared the old build after you allowed it"));
      await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
      await expect(assistant(page).last()).toContainText(`I started the helpers (${t})`);
      const tree = await liveTree(page, info);
      await expandAll(tree);
      await expect(row(tree, CLEAN)).toHaveAttribute("aria-level", "3", { timeout: REPLY_TIMEOUT });
      await closeTree(page, info);
      expect(await liveRunState(page, sid), "turn ended, nothing asked yet").not.toBe("waiting_for_approval");
      const second = await liveSecond(browser, info, account, sid);
      try {
        await expect(assistant(second.page).last()).toContainText(`I started the helpers (${t})`, { timeout: REPLY_TIMEOUT });
        const tAsk = Date.now();
        await mockSignal(go);
        // The root chat (turn over) shows the helper's card and says it waits for you: state, sidebar mark, tree row.
        const rootCard = liveAsk(page);
        await expect(rootCard).toBeVisible({ timeout: REPLY_TIMEOUT });
        times.rootCardMs = Date.now() - tAsk;
        await expect(rootCard).toHaveAttribute("data-state", "pending");
        await expect(rootCard.getByTestId("helper-path")).toContainText(CLEAN);
        const rid = await rootCard.getAttribute("data-ask");
        await expect.poll(() => liveRunState(page, sid), { timeout: 20_000 }).toBe("waiting_for_approval");
        times.waitingStateMs = Date.now() - tAsk;
        const card2 = liveAsk(second.page);
        await expect(card2).toBeVisible({ timeout: REPLY_TIMEOUT });
        times.secondCardMs = Date.now() - tAsk;
        if (rid) await expect(card2).toHaveAttribute("data-ask", rid);
        if (!isMobile(info)) {
          await expect(liveSideRow(page).getByTestId("row-needs")).toBeVisible({ timeout: 20_000 });
          await expect(liveSideRow(second.page).getByTestId("row-needs")).toBeVisible({ timeout: 20_000 });
        }
        await liveShot(page, "bg-ask-root-waiting", await liveTheme(page));
        await liveShot(second.page, "bg-ask-second-screen", await liveTheme(second.page));
        const tree2 = await liveTree(page, info);
        await expandAll(tree2);
        await expect(ownRow(row(tree2, CLEAN))).toContainText(/Waiting for your OK|needs your OK/i, { timeout: 20_000 });
        await liveShot(page, "bg-ask-tree-waiting", await liveTheme(page));
        await closeTree(page, info);

        // Answer in the helper's own chat: the second screen and the root chat resolve, the chat stops waiting.
        const { runId, memberId } = await liveOpen(page, info, CLEAN);
        const inHelper = liveAsk(layer(page));
        await expect(inHelper).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
        await liveShot(page, "bg-ask-helper-chat", await liveTheme(page));
        const tAnswer = Date.now();
        await Promise.all([
          page.waitForRequest((r) => isAnswer(r, /"(once|approve|allow)"/)),
          inHelper.getByRole("button", { name: "Allow once" }).click(),
        ]);
        await expect(inHelper.locator(LIVE_RESULT)).toHaveText(/Allowed once/, { timeout: REPLY_TIMEOUT });
        await expect(card2.locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        times.secondResolvedMs = Date.now() - tAnswer;
        await liveShot(second.page, "bg-ask-resolved-second-screen", await liveTheme(second.page));
        await expect.poll(() => liveRunState(page, sid), { timeout: 30_000 }).not.toBe("waiting_for_approval");
        times.stateClearedMs = Date.now() - tAnswer;
        await expect.poll(async () => liveTranscript(page, runId, memberId), { timeout: REPLY_TIMEOUT }).toContain(`RAN-${t}`);
        await expect(layer(page).getByTestId("member-status")).toContainText(/Done/i, { timeout: REPLY_TIMEOUT });
        await liveShot(page, "bg-ask-resolved-helper-chat", await liveTheme(page));
        await page.goBack();
        await expect(liveAsk(page).locator(LIVE_RESULT)).toHaveText(/Answered on another screen|Allowed once/, { timeout: REPLY_TIMEOUT });
        if (!isMobile(info)) {
          await expect(liveSideRow(page).getByTestId("row-needs")).toHaveCount(0, { timeout: 20_000 });
          await expect(liveSideRow(second.page).getByTestId("row-needs")).toHaveCount(0, { timeout: 20_000 });
        }
        await liveShot(page, "bg-ask-resolved-root", await liveTheme(page));
        // Both sockets: the ask and its end (swarm.ask / swarm.ask.done) and the card's approval.responded.
        for (const [name, fr] of [["first", frames], ["second", second.frames]] as const) {
          const kinds = fr.filter((f) => !rid || f.request === rid).map((f) => f.type ?? f.kind);
          expect(kinds, `${name} screen's socket`).toEqual(expect.arrayContaining(["swarm.ask.done", "approval.responded"]));
        }
        expect(frames.filter((f) => f.kind === "swarm.ask").length + second.frames.filter((f) => f.kind === "swarm.ask").length).toBeGreaterThan(0);
      } finally {
        liveLog(info, "frames-bg-ask-second", second.frames);
        await second.context.close();
      }
    } finally {
      await mockSignal(go);
      liveLog(info, "frames-bg-ask", frames);
      liveLog(info, "times-bg-ask", times);
    }
  });

  test("(e) expired: stopping a helper while its card waits says so on every screen (approval.expired)", async ({ appPage: page, account, browser }, info) => {
    const t = liveTag(info);
    const go = `go-${t}`;
    const frames = liveFrames(page);
    const times: Record<string, number> = {};
    try {
      const sid = await liveStart(page, backgroundAsk(t, go, "Never ran"));
      await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
      const second = await liveSecond(browser, info, account, sid);
      try {
        await expect(assistant(second.page).last()).toContainText(`I started the helpers (${t})`, { timeout: REPLY_TIMEOUT });
        await mockSignal(go);
        const rootCard = liveAsk(page);
        await expect(rootCard).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
        const rid = await rootCard.getAttribute("data-ask");
        const card2 = liveAsk(second.page);
        await expect(card2).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
        const { runId, memberId } = await liveOpen(page, info, CLEAN);
        const inHelper = liveAsk(layer(page));
        await expect(inHelper).toHaveAttribute("data-state", "pending", { timeout: REPLY_TIMEOUT });
        const tStop = Date.now();
        await Promise.all([
          page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith(`/members/${memberId}/stop`)),
          layer(page).getByRole("button", { name: `Stop ${CLEAN}` }).first().click(),
        ]);
        await expect.poll(() => frames.filter((f) => f.type === "approval.expired").length, { timeout: REPLY_TIMEOUT }).toBeGreaterThan(0);
        times.expiredFrameMs = Date.now() - tStop;
        await expect(inHelper.locator(LIVE_RESULT)).toHaveText(/expired|no longer waiting/i, { timeout: 20_000 });
        await expect(card2.locator(LIVE_RESULT)).toHaveText(/expired|no longer waiting/i, { timeout: 20_000 });
        times.secondExpiredMs = Date.now() - tStop;
        // Recovery: the stopped helper can't retry it, so its own chat offers "Send to Vixi instead" (no "Ask again"
        // that would go nowhere); the main chat's card offers "Ask again" (to Vixi), as the root's own cards do.
        await expect(inHelper.getByTestId("helper-approval-ask-again")).toHaveCount(0);
        await expect(card2.getByTestId("helper-approval-ask-again")).toBeVisible();
        await liveShot(page, "expired-helper-chat", await liveTheme(page));
        await liveShot(second.page, "expired-second-screen", await liveTheme(second.page));
        await page.goBack();
        await expect(liveAsk(page).locator(LIVE_RESULT)).toHaveText(/expired|no longer waiting/i, { timeout: 20_000 });
        await expect(liveAsk(page).getByTestId("helper-approval-ask-again")).toBeVisible();
        await liveShot(page, "expired-root", await liveTheme(page));
        await expect.poll(() => liveRunState(page, sid), { timeout: 30_000 }).not.toBe("waiting_for_approval");
        expect(await liveTranscript(page, runId, memberId)).not.toMatch(new RegExp(`RAN-${t}\\\\n|RAN-${t}\\n`));
        expect(second.frames.some((f) => f.type === "approval.expired" && (!rid || f.request === rid)), "second screen got approval.expired").toBe(true);
        if (!isMobile(info)) await expect(liveSideRow(page).getByTestId("row-needs")).toHaveCount(0, { timeout: 20_000 });
      } finally {
        liveLog(info, "frames-expired-second", second.frames);
        await second.context.close();
      }
    } finally {
      await mockSignal(go);
      liveLog(info, "frames-expired", frames);
      liveLog(info, "times-expired", times);
    }
  });

  test("dark: the live tree, a depth-2 helper's chat and its approval card", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, root: `root-${t}`, notes: `notes-${t}` };
    await page.goto("/app");
    const theme = await page.evaluate(() => { const v = localStorage.getItem("hermes:theme"); localStorage.setItem("hermes:theme", "system"); return v; });
    try {
      await page.emulateMedia({ colorScheme: "dark" });
      await newChat(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN,
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf ./dist-${t}; echo RAN-${t}` } },
          { text: `You said no (${t})` })), { text: `Repo ready (${t})` }), goal(NOTES_LIVE, ...mLoop("NOTES", t, keys.notes))),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      await mockSignal(keys.go);
      await expect(liveAsk(page)).toBeVisible({ timeout: REPLY_TIMEOUT });
      const tree = await liveTree(page, info);
      await expandAll(tree);
      await liveShot(page, "depth2-approval-tree", "dark");
      await closeTree(page, info);
      await liveShot(page, "depth2-approval-root", "dark");
      await liveOpen(page, info, CLEAN);
      await expect(liveAsk(layer(page))).toBeVisible();
      await liveShot(page, "depth2-approval-helper-chat", "dark");
      await liveAsk(layer(page)).getByRole("button", { name: "Deny" }).click();
      await expect(liveAsk(layer(page)).locator(LIVE_RESULT)).toHaveText("Denied");
      await liveShot(page, "depth2-deny-helper-chat", "dark");
    } finally {
      await mockSignal(keys.go, keys.root, keys.notes);
      await page.evaluate((v) => { if (v === null) localStorage.removeItem("hermes:theme"); else localStorage.setItem("hermes:theme", v); }, theme);
      await page.emulateMedia({ colorScheme: null });
    }
  });

  test("(g) seen clock: a helper's approval counts only while a screen shows it, waits when none does, then the timer allows it", async ({ appPage: page }, info) => {
    const t = liveTag(info);
    const keys = { go: `go-${t}`, root: `root-${t}` };
    const log: Array<{ at: number; step: string; counting?: boolean; paused?: boolean; remainingMs?: number; endsAt?: number | null; floor?: string | null; pill?: string }> = [];
    try {
      const sid = await liveStart(page, mSteps(
        mDelegate(goal(PARENT, mDelegate(goal(CLEAN,
          // A recursive delete in a scratch dir: Manual asks, but it is no irreversible delete (no "delete" floor), so the
          // timer may allow it (a floor never counts: ./dist would wait for the person whatever the screens do).
          { wait: keys.go, timeout_ms: 240_000, tool: "terminal", input: { command: `rm -rf /tmp/vixi-seen-${t}; echo RAN-${t}` } },
          { text: `Cleared after the timer (${t})` })), { text: `Repo ready (${t})` })),
        { wait: keys.root, timeout_ms: 300_000, text: `Release ready (${t})` }));
      const set = await edgeAs(page, "PUT", `/hermes-cloud/sessions/${encodeURIComponent(sid)}/answer-timer`, { enabled: true, seconds: 20 });
      expect(set.status, "answer timer on for this chat").toBeLessThan(300);
      await mockSignal(keys.go);
      const card = page.locator('[data-testid="approval-card"], [data-testid="helper-approval-card"]').filter({ hasText: `vixi-seen-${t}` }).first();
      await expect(card).toBeVisible({ timeout: REPLY_TIMEOUT });
      const rid = await card.getAttribute("data-ask");
      type Card = { id: string; kind: string; counting?: boolean; paused: boolean; remainingMs: number; endsAt?: number; floor: string | null };
      const read = async (step: string) => {
        const r = await edgeAs<{ cards?: Card[] }>(page, "GET", `/hermes-cloud/sessions/${encodeURIComponent(sid)}/answer-timer`);
        const c = (r.body?.cards ?? []).find((x) => x.id === rid);
        const pill = await card.locator('[data-testid="timer-pill"], [data-testid="timer-waits"]').first().innerText({ timeout: 300 }).catch(() => "");
        log.push({ at: Date.now(), step, counting: c?.counting, paused: c?.paused, remainingMs: c?.remainingMs, endsAt: c?.endsAt ?? null, floor: c?.floor ?? null, pill });
        return c;
      };
      // On screen: the clock counts (`counting`, `endsAt`) and the card shows the countdown.
      await expect.poll(async () => (await read("shown"))?.counting, { timeout: 15_000 }).toBe(true);
      expect((await read("shown"))?.kind).toBe("helper_approval");
      expect((await read("shown"))?.floor ?? null, "no floor: the clock may decide").toBeNull();
      expect(typeof (await read("shown"))?.endsAt).toBe("number");
      await expect(card.getByTestId("timer-pill")).toBeVisible();
      await liveShot(page, "seen-clock-counting", await liveTheme(page));
      // Tab hidden: no seen pings, the 5 s lease lapses, the clock stops (and stays still).
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(async () => (await read("tab hidden"))?.counting, { timeout: 15_000 }).toBe(false);
      const still1 = (await read("tab hidden"))!.remainingMs;
      await page.waitForTimeout(3000);
      const still2 = (await read("tab hidden"))!.remainingMs;
      expect(still2, "a hidden tab's card does not count").toBe(still1);
      expect(still1, "it had counted, and did not run out").toBeGreaterThan(0);
      await page.evaluate(() => {
        delete (document as unknown as Record<string, unknown>).visibilityState;
        delete (document as unknown as Record<string, unknown>).hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(async () => (await read("tab back"))?.counting, { timeout: 15_000 }).toBe(true);
      // Another chat on screen (the card is nowhere): it waits for you.
      await newChat(page);
      await expect.poll(async () => (await read("other chat"))?.counting, { timeout: 15_000 }).toBe(false);
      const away = (await read("other chat"))!.remainingMs;
      await page.waitForTimeout(3000);
      expect((await read("other chat"))!.remainingMs, "no screen shows it: still").toBe(away);
      // Back on the chat: it counts again from where it stopped, and the timer allows it (Allowed after 20 s).
      await page.goto(`/app?s=${encodeURIComponent(sid)}`);
      await expect(card).toBeVisible({ timeout: REPLY_TIMEOUT });
      await expect.poll(async () => (await read("back"))?.counting, { timeout: 15_000 }).toBe(true);
      expect((await read("back"))!.remainingMs).toBeLessThanOrEqual(away);
      await expect(card.locator(LIVE_RESULT)).toContainText(/Approved automatically/i, { timeout: 40_000 });
      log.push({ at: Date.now(), step: "allowed by the timer" });
      await liveShot(page, "seen-clock-allowed", await liveTheme(page));
      expect(await read("allowed"), "the card is settled").toBeUndefined();
    } finally {
      liveLog(info, "seen-clock", log);
      await mockSignal(keys.go, keys.root);
    }
  });
});
