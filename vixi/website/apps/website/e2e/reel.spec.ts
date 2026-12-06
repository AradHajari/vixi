import { expect, test, type Locator, type Page } from "@playwright/test";

/** The hero reel's segmented progress bar: clicking or dragging picks a scene and plays it from its start; clicking always (re)starts playback. */

async function state(reel: Locator) {
  return reel.evaluate((el: HTMLElement) => {
    const [ss, st] = (el.dataset.seek ?? "-1:-1").split(":").map(Number);
    return { scene: Number(el.dataset.scene), t: Number(el.dataset.sceneT), playing: el.dataset.playing === "true", seekScene: ss, seekT: st };
  });
}

async function open(page: Page) {
  await page.goto("/");
  const reel = page.locator("[data-reel]");
  await reel.scrollIntoViewIfNeeded();
  await expect(reel).toHaveAttribute("data-playing", "true");
  return reel;
}

async function point(seg: Locator, f: number) {
  const box = (await seg.boundingBox())!;
  return { x: box.x + box.width * f, y: box.y + box.height / 2 };
}

test.describe("hero reel scrubbing", () => {
  test("another scene's segment starts that scene from the beginning; the playing scene's segment scrubs to the click", async ({ page }) => {
    const reel = await open(page);
    const segs = reel.locator("[data-seg]");
    const n = await segs.count();
    expect(n).toBeGreaterThan(3);
    for (let k = 1; k < n; k++) {
      const dur = Number(await segs.nth(k).getAttribute("data-dur"));
      // Clicking a scene that is not playing: it starts from its beginning, wherever on the segment the click lands.
      const p = await point(segs.nth(k), 0.7);
      await page.mouse.click(p.x, p.y);
      let s = await state(reel);
      expect(s.seekScene, `segment ${k} (first click)`).toBe(k);
      expect(s.seekT, `segment ${k} (first click)`).toBe(0);
      // Clicking the segment of the scene that is now playing: it jumps to the clicked point.
      for (const f of [0.3, 0.8]) {
        const q = await point(segs.nth(k), f);
        await page.mouse.click(q.x, q.y);
        s = await state(reel);
        expect(s.seekScene, `segment ${k} at ${f}`).toBe(k);
        expect(Math.abs(s.seekT - f * dur), `segment ${k} at ${f}`).toBeLessThan(dur * 0.03 + 10);
      }
    }
  });

  test("dragging across the bar switches scenes, and playback resumes on release", async ({ page }) => {
    const reel = await open(page);
    const segs = reel.locator("[data-seg]");
    const a = await point(segs.nth(1), 0.1);
    const b = await point(segs.nth(2), 0.6);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, a.y, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    const mid = await state(reel);
    expect(mid.scene).toBe(2);
    expect(mid.playing).toBe(false);
    await page.mouse.up();
    const s = await state(reel);
    expect(s.seekScene).toBe(2);
    expect(s.seekT).toBe(0);
    await expect(reel).toHaveAttribute("data-playing", "true");
  });

  test("re-clicking the first or the current segment never stops playback", async ({ page }) => {
    const reel = await open(page);
    const first = reel.locator("[data-seg]").first();
    for (let i = 0; i < 3; i++) {
      const p = await point(first, 0.05);
      await page.mouse.click(p.x, p.y);
      const before = await state(reel);
      expect(before.scene).toBe(0);
      await expect(reel).toHaveAttribute("data-playing", "true");
      await expect.poll(async () => (await state(reel)).t, { timeout: 4000 }).toBeGreaterThan(before.t + 300);
    }
    // The current segment (whatever is playing now) too.
    const cur = (await state(reel)).scene;
    const p = await point(reel.locator("[data-seg]").nth(cur), 0.3);
    await page.mouse.click(p.x, p.y);
    const before = await state(reel);
    await expect(reel).toHaveAttribute("data-playing", "true");
    await expect.poll(async () => (await state(reel)).t, { timeout: 4000 }).toBeGreaterThan(before.t + 300);
  });

  test("arrow keys move between scenes", async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "keyboard only");
    const reel = await open(page);
    const first = reel.locator("[data-seg]").first();
    await first.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await state(reel)).scene).toBe(1);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await state(reel)).scene).toBe(0);
  });

  test("a scene is a mini-film: steps tick, the result builds, the approval taps itself, then a follow-through line", async ({ page }) => {
    test.setTimeout(60_000);
    const reel = await open(page);
    const first = reel.locator("[data-seg]").first();
    const p = await point(first, 0.2);
    await page.mouse.click(p.x, p.y);
    await expect(reel).toHaveAttribute("data-reel-v", "2");
    // Script time is 1.4x slower on screen: the steps (~5 s), the result (~8 s), the approval (~10.5 s), the follow-through (~14 s).
    await expect(reel.locator("[data-reel-steps] li").first()).toBeVisible({ timeout: 5000 });
    await expect(reel.locator("[data-reel-result], [data-engine-card]").first()).toBeVisible({ timeout: 15000 });
    await expect(reel.locator("[data-reel-approval]")).toBeVisible({ timeout: 20000 });
    await expect(reel.locator("[data-reel-follow]")).toBeVisible({ timeout: 25000 });
  });
});
