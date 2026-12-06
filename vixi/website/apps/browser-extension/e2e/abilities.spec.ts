// End-to-end: the browser-agent abilities of docs/BROWSER-PARITY.md in the built extension (Playwright's own Chromium, never the
// owner's browser): modifiers and triple click, key repeat, scroll at a point, find by description, form_input, zoomed and scaled
// screenshots, top-level await, console / network patterns, resize by tab, drop by coordinates, and a recording.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type Page, chromium, expect, test } from "@playwright/test";
import { FakeHermes, type InvokeResult } from "./fake-server";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));

let server: FakeHermes;
let context: BrowserContext;
let userDataDir: string;
let base: string;
let pages: string;
let tab = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  server = new FakeHermes();
  base = await server.start();
  pages = base.replace("127.0.0.1", "localhost");
  userDataDir = mkdtempSync(join(tmpdir(), "hermes-ext-abilities-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: process.env.HEADED !== "1",
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    viewport: { width: 1200, height: 800 },
  });
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent("serviceworker");
  const extensionId = new URL(sw.url()).host;
  // Pair the way a user does: options (custom server), popup Connect, the app tab's Allow.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator('input[name="server"][value="custom"]').check();
  await options.locator("#custom-origin").fill(base);
  await options.keyboard.press("Enter");
  await options.locator("#server-trust-connect").click();
  await expect(options.locator("#server-note")).toContainText("Using");
  await options.locator("#device-name").fill("E2E Abilities");
  await options.locator("#device-name").dispatchEvent("change");
  await expect(options.locator("#saved")).toHaveText("Saved");
  await options.close();
  const popup: Page = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const appTab = context.waitForEvent("page", (p) => p.url().includes("/app/connect/browser"));
  await popup.locator("#connect").click();
  const app = await appTab;
  await app.evaluate(async (code) => (await fetch("/v1/nodes/pair/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) })).status, "WXYZ-2345");
  await app.close();
  await server.until(() => server.registers.length > 0, 20_000, "node.register");
});

test.afterAll(async () => {
  await context?.close();
  await server?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
});

const ok = (r: InvokeResult) => {
  expect(r.ok, JSON.stringify(r.result).slice(0, 600)).toBe(true);
  return r.result;
};
const refFor = (snapshot: string, needle: string) => {
  const line = snapshot.split("\n").find((l) => l.includes(needle));
  const m = line && /\[ref=(e\d+)\]/.exec(line);
  if (!m) throw new Error(`no ref for ${needle} in\n${snapshot}`);
  return m[1]!;
};
const ev = async (expression: string) => ok(await server.invoke("browser.evaluate", { tab, expression })).value;
const rect = async (selector: string) => ok(await server.invoke("browser.dom", { tab, selector, mode: "box" })).rect as { x: number; y: number; width: number; height: number };
const page = () => context.pages().find((p) => p.url().startsWith(`${pages}/test/abilities.html`))!;

test("open the page; snapshot filter=interactive and depth are smaller; text main=true is the article", async () => {
  const opened = ok(await server.invoke("browser.open", { url: `${pages}/test/abilities.html` }));
  tab = opened.tab as string;
  const all = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  const inter = ok(await server.invoke("browser.snapshot", { tab, filter: "interactive" })).snapshot as string;
  expect(all).toContain('heading "Abilities page"');
  expect(inter).not.toContain("heading");
  expect(inter.split("\n").every((l) => l.includes("[ref="))).toBe(true);
  expect(inter.length).toBeLessThan(all.length);
  const main = ok(await server.invoke("browser.text", { tab, main: true }));
  expect(main.main).toBe("article");
  expect(main.text as string).toContain("quick brown fox");
  expect(main.text as string).toContain("Abilities page");
  expect(main.text as string).not.toContain("Footer junk");
  expect(ok(await server.invoke("browser.text", { tab })).text as string).toContain("Footer junk");
});

test("click with modifiers is a trusted click with the keys held; clicks=3 selects the paragraph", async () => {
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  ok(await server.invoke("browser.click", { tab, ref: refFor(s, '"Mod click"'), modifiers: ["cmd", "shift"] }));
  expect(await ev("document.getElementById('mods').textContent")).toBe("meta+shift+trusted");
  const bad = await server.invoke("browser.click", { tab, ref: refFor(s, '"Mod click"'), modifiers: ["hyper"] });
  expect(bad.ok).toBe(false);
  expect(bad.result.error?.message).toContain("unknown modifier");
  const box = await rect("#tri");
  ok(await server.invoke("browser.click", { tab, x: box.x + 20, y: box.y + box.height / 2, clicks: 3 }));
  expect(await ev("getSelection().toString().trim()")).toBe("Triple click selects this whole paragraph of text for you.");
});

test("press: key repeat and a sequence", async () => {
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  ok(await server.invoke("browser.click", { tab, ref: refFor(s, '"Notes"') }));
  expect(ok(await server.invoke("browser.press", { tab, key: "a", repeat: 5 }))).toMatchObject({ pressed: true, repeat: 5 });
  expect(await ev("document.getElementById('ta').value")).toBe("aaaaa");
  ok(await server.invoke("browser.press", { tab, key: "Meta+a Backspace" }));
  expect(await ev("document.getElementById('ta').value")).toBe("");
  expect((await server.invoke("browser.press", { tab, key: "Enter Hyper+q" })).ok).toBe(false);
});

test("scroll at a point is a real wheel there; amount counts ticks of 100 px", async () => {
  const b = await rect("#pane");
  const r = ok(await server.invoke("browser.scroll", { tab, x: b.x + 50, y: b.y + 50, direction: "down", amount: 2 }));
  expect(r.wheel).toBe(true);
  expect(await ev("document.getElementById('pane').scrollTop")).toBe(200);
  expect(await ev("document.getElementById('wheel').textContent")).toBe("wheel");
  expect(await ev("scrollY")).toBe(0); // the page itself did not move
  ok(await server.invoke("browser.scroll", { tab, x: b.x + 50, y: b.y + 50, direction: "up", amount: 1 }));
  expect(await ev("document.getElementById('pane').scrollTop")).toBe(100);
});

test("find by description returns refs; form_input sets a field, select, multi-select, checkbox and date", async () => {
  const f = ok(await server.invoke("browser.find", { tab, query: "search box" }));
  const matches = f.matches as Array<{ ref: string; role: string; name: string }>;
  expect(matches[0]).toMatchObject({ role: "searchbox", name: "Search" });
  ok(await server.invoke("browser.form_input", { tab, ref: matches[0]!.ref, value: "red shoes" }));
  expect(await ev("document.getElementById('q').value")).toBe("red shoes");
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  expect(ok(await server.invoke("browser.form_input", { tab, ref: refFor(s, '"Country"'), value: "Canada" }))).toMatchObject({ value: "ca" });
  expect(ok(await server.invoke("browser.form_input", { tab, ref: refFor(s, '"Tags"'), value: ["Alpha", "c"] }))).toMatchObject({ value: ["a", "c"] });
  expect(await ev("[...document.getElementById('tags').selectedOptions].map(o => o.value).join()")).toBe("a,c");
  ok(await server.invoke("browser.form_input", { tab, ref: refFor(s, '"Newsletter"'), value: true }));
  expect(await ev("document.getElementById('news').checked")).toBe(true);
  expect(ok(await server.invoke("browser.form_input", { tab, selector: "#when", value: "2026-11-23" }))).toMatchObject({ set: true });
  const err = await server.invoke("browser.form_input", { tab, ref: refFor(s, '"Country"'), value: "Atlantis" });
  expect(err.ok).toBe(false);
  expect(err.result.error?.message).toContain("options:");
});

test("screenshot: scale shrinks, a clip (zoom) is enlarged for detail", async () => {
  const full = ok(await server.invoke("browser.screenshot", { tab }));
  const small = ok(await server.invoke("browser.screenshot", { tab, scale: 0.5 }));
  expect(small.width as number).toBeLessThan((full.width as number) * 0.6);
  expect(small.scale).toBe(0.5);
  const zoom = ok(await server.invoke("browser.screenshot", { tab, clip: { x: 0, y: 0, width: 300, height: 150 } }));
  expect(zoom.width as number).toBeGreaterThanOrEqual(850);   // 3x, not the 300 px of the clip
  expect(zoom.scale).toBe(3);
  const jpeg = Buffer.from(zoom.data as string, "base64");
  expect(jpeg[0]).toBe(0xff);
});

test("evaluate: top-level await and a return body", async () => {
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "const r = await fetch('/test/page2.html'); r.status" }))).toEqual({ value: 200 });
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "const r = await fetch('/test/page2.html');\nreturn (await r.text()).includes('Second page')" }))).toEqual({ value: true });
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "document.title" }))).toEqual({ value: "Abilities page" });
});

test("console pattern and network url_pattern filter by regular expression", async () => {
  const c = ok(await server.invoke("browser.console", { tab, pattern: "boom|nothing-else" }));
  expect((c.entries as Array<{ text: string }>).map((e) => e.text)).toEqual(["boom error"]);
  const both = ok(await server.invoke("browser.console", { tab, pattern: "^(hello|boom)" }));
  expect((both.entries as unknown[]).length).toBe(2);
  const n = ok(await server.invoke("browser.network", { tab, url_pattern: "page2\\.html\\?x=\\d", reload: true, wait_ms: 1500 }));
  expect((n.requests as Array<{ url: string }>).length).toBeGreaterThanOrEqual(1);
  expect((n.requests as Array<{ url: string }>).every((r) => /page2\.html\?x=1/.test(r.url))).toBe(true);
  expect((await server.invoke("browser.console", { tab, pattern: "(" })).result.error?.message).toContain("regular expression");
});

test("window resize by tab (no window id needed)", async () => {
  const w = ok(await server.invoke("browser.window", { action: "resize", tab, width: 900, height: 650 }));
  expect(w.width).toBe(900);
  expect(w.height).toBe(650);
  expect((await server.invoke("browser.window", { action: "resize" })).result.error?.message).toContain("window");
});

test("upload by coordinates drops the file on the zone", async () => {
  const b = await rect("#drop");
  const r = ok(await server.invoke("browser.upload", { tab, x: b.x + 10, y: b.y + 10, files: [{ name: "shot.png", mime: "image/png", data_b64: Buffer.from("png").toString("base64") }] }));
  expect(r.via).toBe("drop");
  expect(await ev("document.getElementById('dropped').textContent")).toBe("shot.png");
});

test("record: start, act, stop, read the frames (a click is marked), clear", async () => {
  const start = ok(await server.invoke("browser.record", { tab, action: "start", max_frames: 10, width: 480 }));
  expect(start).toMatchObject({ recording: true, frames: 1 });
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  ok(await server.invoke("browser.click", { tab, ref: refFor(s, '"Mod click"') }));
  ok(await server.invoke("browser.scroll", { tab, direction: "down" }));
  expect(ok(await server.invoke("browser.record", { tab, action: "status" }))).toMatchObject({ recording: true, frames: 3 });
  expect(ok(await server.invoke("browser.record", { tab, action: "stop" }))).toEqual({ recording: false, frames: 3 });
  const f1 = ok(await server.invoke("browser.record", { tab, action: "frame", index: 1 })) as { data: string; tool: string; click?: { x: number; y: number }; width: number; vw: number };
  expect(f1.tool).toBe("click");
  expect(f1.click?.x).toBeGreaterThan(0);
  expect(f1.width).toBeLessThanOrEqual(480);
  expect(f1.vw).toBeGreaterThan(800);
  expect(Buffer.from(f1.data, "base64")[0]).toBe(0xff);
  expect(f1.data.length).toBeLessThan(200_000);
  expect((await server.invoke("browser.record", { tab, action: "frame", index: 9 })).ok).toBe(false);
  expect(ok(await server.invoke("browser.record", { tab, action: "clear" }))).toEqual({ cleared: true });
  expect(ok(await server.invoke("browser.record", { tab, action: "status" }))).toEqual({ recording: false, frames: 0 });
  expect(page()).toBeTruthy();
});
