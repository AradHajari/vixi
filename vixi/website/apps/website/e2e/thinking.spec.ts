// Live thinking: streamed into one panel at the top of the turn, open while thinking, closed right after, max height,
// follows the newest words unless the user scrolls up. Mock-only (the mock streams `_reasoning` deltas for "think").
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { MOCK, expect, test } from "./fixtures";

const EVIDENCE = evidenceDir("thinking", "../../docs/test-report-native/evidence/thinking");

test.describe("thinking panel", () => {
  test.skip(!MOCK, "needs the mock-api reasoning stream");

  test("streams open, follows the newest thinking, closes when the answer starts", async ({ appPage: page }, info) => {
    mkdirSync(EVIDENCE, { recursive: true });
    await page.getByLabel("Message Vixi").fill("Please think about the best way to say hello");
    await page.keyboard.press("Enter");
    // Since 296c698e3 the live thinking is the turn's working row at the bottom (turn-status, "calm by default": one
    // line with a peek); it opens under the row and goes when the turn ends. The finished turn then keeps one quiet
    // "Thought …" panel at its top (thought, data-live=false), closed until the reader opens it.
    const live = page.getByTestId("turn-status").last();
    const body = page.getByTestId("thought-body");
    await expect(live).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("thinking-peek").last()).not.toBeEmpty();
    await live.click();
    await expect(live).toHaveAttribute("aria-expanded", "true");
    await expect.poll(async () => body.evaluate((e) => e.scrollHeight > e.clientHeight + 40)).toBe(true);
    const maxH = await body.evaluate((e) => e.clientHeight);
    expect(maxH).toBeLessThanOrEqual(220);
    await expect.poll(async () => body.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeLessThan(24);
    await page.screenshot({ path: `${EVIDENCE}/${info.project.name}-1-live-open.png` });
    // scroll up: it stops following
    await body.evaluate((e) => { e.scrollTop = 0; });
    const len = (await body.textContent())!.length;
    await expect.poll(async () => (await body.textContent())!.length).toBeGreaterThan(len + 60);
    expect(await body.evaluate((e) => e.scrollTop)).toBeLessThan(30);
    await page.screenshot({ path: `${EVIDENCE}/${info.project.name}-2-scrolled-up.png` });
    // once the turn is done the live row and its thinking go; the turn keeps one closed "Thought" panel at its top
    const panel = page.getByTestId("thought");
    await expect(panel).toHaveAttribute("data-live", "false", { timeout: 30_000 });
    await expect(page.getByTestId("turn-status")).toHaveCount(0, { timeout: 30_000 });
    await expect(panel.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    await panel.getByRole("button").click();
    await expect(panel.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByTestId("thought-body")).toBeVisible();
    await panel.getByRole("button").click();
    await expect(panel.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    await page.screenshot({ path: `${EVIDENCE}/${info.project.name}-3-closed.png` });
    // one panel only, above the answer
    await expect(panel).toHaveCount(1);
    const order = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="thought"]')!, a = document.querySelector('[data-testid="assistant-text"]')!;
      return !!(t.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
  });
});
