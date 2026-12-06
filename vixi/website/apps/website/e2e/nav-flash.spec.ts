// In-app navigation never flashes a blank frame (owner report 2026-11-23: "a black screen for a moment when I change from
// settings to chat"). Cause: AppRoot's `toSignIn` depended on the pathname, so every route change re-ran the account load
// (Splash, every request again). A CDP screencast records the page while Settings <-> chat; a frame with one flat colour
// (the app always shows a sidebar and text) that lasts over 50 ms fails the test. Dark theme: black is the visible one.
// @ts-expect-error playwright-core ships no types for its bundled PNG decoder
import { PNG } from "playwright-core/lib/utilsBundle";
import type { CDPSession, Page } from "@playwright/test";
import { MOCK, expect, gotoTab, test } from "./fixtures";

test.skip(!MOCK, "mock API");
// The mock API lacks a few newer read routes (404s in the console); this test is about frames, not those.
test.use({ allowConsole: [/status of 404/] });

interface Frame { t: number; flat: boolean }
function isFlat(b64: string): boolean {
  const p = PNG.sync.read(Buffer.from(b64, "base64"));
  let min = 255, max = 0;
  for (let i = 0; i < p.data.length; i += 28) { const l = (p.data[i]! + p.data[i + 1]! + p.data[i + 2]!) / 3; if (l < min) min = l; if (l > max) max = l; }
  return max - min < 4;
}
async function record(page: Page, cdp: CDPSession, go: () => Promise<void>): Promise<number> {
  const frames: Frame[] = [];
  cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ t: (f.metadata.timestamp ?? 0) * 1000, flat: isFlat(f.data) });
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: 400, maxHeight: 400 });
  await page.waitForTimeout(300);
  await go();
  await page.waitForTimeout(1200);
  await cdp.send("Page.stopScreencast");
  let worst = 0;
  frames.forEach((f, i) => { if (f.flat) worst = Math.max(worst, (frames[i + 1]?.t ?? f.t + 16) - f.t); });
  return worst;
}

test("Settings -> chat -> Settings shows no blank frame over 50 ms", async ({ appPage: page, browserName }) => {
  test.skip(browserName !== "chromium", "CDP screencast");
  await page.emulateMedia({ colorScheme: "dark" });
  // A slow account read, as on a phone network: a navigation that re-ran the load would sit on the splash for this long.
  let meReads = 0;
  await page.route("**/v1/me", async (route) => { meReads++; await new Promise((r) => setTimeout(r, 400)); await route.continue(); });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const toSettings = await record(page, cdp, () => gotoTab(page, "Settings"));
  const toChat = await record(page, cdp, async () => { await gotoTab(page, "Chat"); });
  expect(toSettings, "blank ms going to Settings").toBeLessThanOrEqual(50);
  expect(meReads, "the account must not be re-read on navigation").toBe(0);
  expect(toChat, "blank ms going to chat").toBeLessThanOrEqual(50);
});
