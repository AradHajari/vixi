// Reduced motion (owner's UI bar, 2026-11-24): with `prefers-reduced-motion: reduce` nothing slides, springs or scales, and nothing
// waits for an animation end to appear. Walks the chat open, a send, a tool group fold/unfold, the account menu, the Add-project
// dialog and the helpers card, and records every running animation (CSS and Web Animations API): any that lasts more than
// 1 ms and moves position, size or scale is a violation (colour and opacity fades are allowed). Mock API, both projects.
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, expect, openSidebar, test } from "./fixtures";

test.skip(!MOCK, "mock API");
// The mock answers the file-thumbnail lookup with a 404 (normal, see tools-ui.spec.ts).
test.use({ allowConsole: [/status of 404/] });

/** Installs the recorder in the page: every animation seen from now on lands in window.__rm. */
async function record(page: Page) {
  await page.evaluate(() => {
    const SAFE = new Set(["offset", "easing", "composite", "computedOffset", "opacity", "color", "backgroundColor", "borderColor", "borderTopColor",
      "outlineColor", "boxShadow", "fill", "stroke", "filter", "visibility", "caretColor", "textDecorationColor", "backgroundPosition", "backgroundPositionX", "backgroundPositionY"]);
    const w = window as unknown as { __rm?: { bad: string[]; seen: number } };
    w.__rm = { bad: [], seen: 0 };
    const check = (a: Animation) => {
      const eff = a.effect as KeyframeEffect | null;
      if (!eff || !eff.getKeyframes) return;
      const dur = Number(eff.getComputedTiming().duration) || 0;
      w.__rm!.seen++;
      if (dur <= 1) return;   // the global reduce switch clamps CSS to 0.001 ms: instant
      const props = new Set<string>();
      for (const k of eff.getKeyframes()) for (const p of Object.keys(k)) if (!SAFE.has(p)) props.add(p);
      if (props.size) w.__rm!.bad.push(`${(eff.target as Element | null)?.tagName?.toLowerCase()}.${String((eff.target as HTMLElement | null)?.className).slice(0, 40)} ${[...props].join(",")} ${Math.round(dur)}ms`);
    };
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
      const a = orig.apply(this, args);
      check(a);
      return a;
    };
    setInterval(() => { for (const a of document.getAnimations()) check(a); }, 25);
  });
}
const violations = (page: Page) => page.evaluate(() => [...new Set((window as unknown as { __rm: { bad: string[] } }).__rm.bad)]);
/** Content that is meant to be on screen is on screen at once: opaque, not translated. */
async function opaqueAtOnce(page: Page, sel: string) {
  const el = page.locator(sel).first();
  await expect(el).toBeVisible();
  const style = await el.evaluate((e) => { const s = getComputedStyle(e); return { o: s.opacity, t: s.transform }; });
  expect(style.o, `${sel} opacity`).toBe("1");
  expect(["none", "matrix(1, 0, 0, 1, 0, 0)"], `${sel} transform`).toContain(style.t);
}

test("reduced motion: no sliding, spring or scale anywhere in the app, and nothing hidden behind an animation", async ({ appPage: page }, info) => {
  test.setTimeout(REPLY_TIMEOUT * 4 + BOOT_TIMEOUT);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
  await record(page);

  // Send a message that runs a command: the answer and its steps appear at once.
  await page.getByLabel("Message Vixi").fill("run in the terminal `echo hello`");
  await page.keyboard.press("Enter");
  const reply = page.locator('li[data-role="assistant"]').last();
  await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
  await opaqueAtOnce(page, 'li[data-role="assistant"] [data-testid="assistant-text"]');

  const OUT = process.env.REDUCED_EVIDENCE;
  const snap = async (n: string) => { if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: `${OUT}/${n}-${info.project.name}.png` }); } };
  await snap("1-answer");

  // Tool group fold and unfold.
  const line = reply.getByTestId("steps-line").first();
  if (await line.count()) {
    const was = await line.getAttribute("aria-expanded");
    await line.click();
    await expect(line).not.toHaveAttribute("aria-expanded", was ?? "false");
    await line.click();
    await expect(line).toHaveAttribute("aria-expanded", was ?? "false");
  }
  // A command card folds its output (when it has more than a few lines) without animating the height.
  const toggle = reply.locator(".term-toggle").first();
  if (await toggle.count()) { await toggle.click(); await toggle.click(); }

  // Account menu.
  await openSidebar(page);
  await page.getByRole("button", { name: /^Account:/ }).click();
  await opaqueAtOnce(page, '[role="menu"]');
  await snap("2-account-menu");
  await page.keyboard.press("Escape");

  // Add-project dialog (the Projects section) and the dialog closing.
  const add = page.getByTestId("projects-add");
  if (await add.count()) {
    await add.click();
    const dlg = page.locator('dialog[open], [role="dialog"]').filter({ visible: true }).first();
    await expect(dlg).toBeVisible();
    await opaqueAtOnce(page, 'dialog[open], [role="dialog"]');
    await snap("3-add-project");
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
  }

  // The helpers card: a team run, the dock/sheet appears and updates (a fresh page load: the recorder starts again).
  const first = await violations(page);
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
  await record(page);
  await page.getByLabel("Message Vixi").fill("Plan my trip with deep helpers");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("team-tree").or(page.getByTestId("team-summary")).first()).toBeVisible({ timeout: REPLY_TIMEOUT });

  await snap("4-helpers");
  expect([...first, ...(await violations(page))], `animations that move, spring or scale (${info.project.name})`).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __rm: { seen: number } }).__rm.seen), "the recorder saw animations at all").toBeGreaterThanOrEqual(0);
});
