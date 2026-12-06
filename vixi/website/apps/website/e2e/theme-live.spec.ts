// The screens before sign-in follow a live light/dark switch of the OS (iPad lane bug: only the app's AppRoot listened, so
// /signin kept the theme it booted with). Each screen boots light, the OS goes dark and back while it is open: <html
// data-theme>, the header's theme toggle icon and the page colour follow, through one cross-fade (a root view transition),
// and instantly under reduced motion. The same spec runs against the installed apps' shell (apps/shell harness, which
// mounts the same VixiShell as Tauri and Capacitor): E2E_BASE_URL=http://127.0.0.1:5180.
// E2E_THEME_SHOTS=<dir>: before/after screenshots per screen and device (evidence), tagged with E2E_THEME_TAG.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const SHOTS = process.env.E2E_THEME_SHOTS;
const TAG = process.env.E2E_THEME_TAG ?? "web";

/** How to bring each pre-sign-in screen up, and what shows it is there. */
const SCREENS: Record<string, { path: string; open?: (p: Page) => Promise<void>; ready: (p: Page) => ReturnType<Page["locator"]> }> = {
  signin: { path: "/signin", ready: (p) => p.locator("#password") },
  signup: { path: "/signup", ready: (p) => p.locator("#name") },
  reset: { path: "/signin", open: (p) => p.getByTestId("forgot-password").click(), ready: (p) => p.getByTestId("reset-password") },
  verify: {
    path: "/signin",
    open: async (p) => {
      await p.getByRole("button", { name: "Email code" }).click();
      // A fresh address each run: codes are rate limited per address. No account is made (the code is never entered).
      await p.locator("#email").fill(`theme-check-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`);
      await p.locator("form button[type=submit]").click();
    },
    ready: (p) => p.locator("#code"),
  },
  callback: { path: "/auth/callback?error=access_denied", ready: (p) => p.getByRole("link", { name: /back/i }) },
};

/** Counts root view transitions (the theme cross-fade) from the first script on. */
async function countTransitions(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __vt: number };
    w.__vt = 0;
    const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const real = d.startViewTransition?.bind(d);
    if (real) d.startViewTransition = (cb: () => void) => { w.__vt++; return real(cb); };
  });
}
const transitions = (page: Page) => page.evaluate(() => (window as unknown as { __vt: number }).__vt);
const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
/** The colour behind the form: the first painted background from <main> up. */
const pageBg = (page: Page) => page.evaluate(() => {
  let el: Element | null = document.querySelector("main");
  while (el && getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)") el = el.parentElement;
  return el ? getComputedStyle(el).backgroundColor : "";
});

async function shot(page: Page, name: string, project: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${TAG}-${project}-${name}.png`) });
}

for (const [name, s] of Object.entries(SCREENS)) {
  test(`${name}: follows a live OS light/dark switch, cross-fading`, async ({ page }, info) => {
    await countTransitions(page);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await page.goto(s.path);
    await s.open?.(page);
    await expect(s.ready(page)).toBeVisible();
    await expect.poll(() => theme(page)).toBe("light");
    const lightBg = await pageBg(page);
    await shot(page, `${name}-1-light`, info.project.name);

    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(500); // the 200 ms cross-fade, settled (the shot shows the bug too, when there is one)
    await shot(page, `${name}-2-dark-live`, info.project.name);
    await expect.poll(() => theme(page), { message: "dark while the screen is open" }).toBe("dark");
    expect(await pageBg(page), "the page colour followed").not.toBe(lightBg);
    // The header toggle (website) shows the action for the theme now on screen.
    const toggle = page.locator("button.theme-toggle");
    if (await toggle.count()) await expect(toggle.locator('svg[data-on="true"] circle')).toHaveCount(1); // the sun: "switch to light"
    const fades = await transitions(page);
    if (await page.evaluate(() => "startViewTransition" in document)) expect(fades, "one cross-fade, no flash").toBe(1);

    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(500);
    await shot(page, `${name}-3-light-again`, info.project.name);
    await expect.poll(() => theme(page)).toBe("light");
    expect(await pageBg(page)).toBe(lightBg);

    // Reduced motion: the same switch, instantly (no transition).
    const before = await transitions(page);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await expect.poll(() => theme(page)).toBe("dark");
    expect(await transitions(page), "no cross-fade under reduced motion").toBe(before);
  });
}
