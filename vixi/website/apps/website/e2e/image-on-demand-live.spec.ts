// Image on demand, live on staging: an image attached to turn 1 is looked at AGAIN after unrelated and tool-heavy turns,
// and the chat shows the "Looked at <file>" row (file_inspect) with a thumbnail. Evidence: docs/test-report-native/evidence/attachments/image-on-demand.
//   E2E_LOCAL_APP=1 sh apps/website/scripts/e2e-staging.sh e2e/image-on-demand-live.spec.ts --project=desktop
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { LIVE, REPLY_TIMEOUT, expect, test } from "./fixtures";
import { mkdirSync } from "node:fs";

const EV = join(process.cwd(), "../../docs/test-report-native/evidence/attachments/image-on-demand");
const assistant = (p: Page) => p.locator('li[data-role="assistant"]');

test.describe("image on demand (live)", () => {
  test.skip(!LIVE, "live only");
  test.describe.configure({ timeout: REPLY_TIMEOUT * 6 + 120_000 });

  test("re-opens an attached image in later turns", async ({ freshPage: page }, info) => {
    mkdirSync(EV, { recursive: true });
    // Read here, not at load: probe-tile.png is git-ignored, and a missing file at load time made the whole suite list 0 tests.
    const TILE = readFileSync(join(EV, "probe-tile.png"));
    const MOUNTAIN = readFileSync(join(process.cwd(), "../../docs/test-report-native/evidence/paint/reference-mountain.jpg"));
    const snap = (n: string) => page.screenshot({ path: join(EV, `${n}-${info.project.name}.png`) });
    async function say(text: string, files: Array<{ name: string; mimeType: string; buffer: Buffer }> = []) {
      const n = await assistant(page).count();
      if (files.length) {
        await page.getByTestId("composer-file-input").setInputFiles(files);
        for (const c of await page.getByTestId("composer-form").getByTestId("file-chip").all()) await expect(c).toHaveAttribute("data-state", "done", { timeout: 60_000 });
      }
      await page.getByLabel("Message Vixi").fill(text);
      await page.getByRole("button", { name: "Send" }).click();
      const r = assistant(page).nth(n);
      await expect(r).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
      return r;
    }
    const r1 = await say("I attached two images. In one short sentence: what is the orange shape and the text under it, and what is the other picture?", [
      { name: "probe-tile.png", mimeType: "image/png", buffer: TILE }, { name: "reference-mountain.jpg", mimeType: "image/jpeg", buffer: MOUNTAIN }]);
    await snap("turn1");
    expect((await r1.innerText())).toMatch(/LYNX[\s-]*6204/i);
    await say("What is 17 times 23? One number.");
    await say("Name three prime numbers above 50. One line.");
    await say("In the terminal run `echo a; echo b; ls ~ | head -3; date`, then create a file notes.txt in the workspace with 3 lines of text, then list it. Reply 'done'.");
    await snap("tool-heavy");
    const r5 = await say("Look at the attached probe-tile image again and tell me the colour of the shape, its number of sides and the exact text under it. One sentence.");
    const looked = r5.getByTestId("tool-pill").filter({ hasText: /Looked at/ });
    const strip = r5.getByTestId("steps-line").first();
    if (!(await looked.first().isVisible()) && (await strip.isVisible())) await strip.click();
    await snap("turn5-looked-at");
    const answer = await r5.innerText();
    console.log("TURN5_ANSWER", answer.replace(/\s+/g, " ").slice(0, 400), "LOOKED_ROWS", await looked.count());
    expect(answer).toMatch(/LYNX[\s-]*6204/i);
    expect(answer).toMatch(/orange/i);
    expect(await looked.count(), "a file_inspect row was shown").toBeGreaterThan(0);
    await looked.first().click();
    await snap("turn5-looked-at-open");
    const r6 = await say("Now look at the mountain picture again. Is there a lake, and what colour is the sky? One sentence.");
    console.log("TURN6_ANSWER", (await r6.innerText()).replace(/\s+/g, " ").slice(0, 300), "ROWS", await r6.getByTestId("tool-pill").filter({ hasText: /Looked at/ }).count());
    await snap("turn6");
  });
});
