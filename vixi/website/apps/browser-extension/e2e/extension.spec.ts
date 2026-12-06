// End-to-end: the built extension (dist/) in Playwright's Chromium against a fake site/control/edge.
// Pairs through the popup, then drives every browser.* tool over the hands channel.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type Page, chromium, expect, test } from "@playwright/test";
import { DEVICE_ID, FakeHermes, type InvokeResult } from "./fake-server";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));

let server: FakeHermes;
let context: BrowserContext;
let userDataDir: string;
let extensionId: string;
let base: string;
// The test pages are served by the same fake server but opened through another host name: the extension blocks every tool
// on the configured Vixi origin itself (tools/policy.ts), so pages on `base` cannot be driven.
let pages: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  server = new FakeHermes();
  base = await server.start();
  pages = base.replace("127.0.0.1", "localhost");
  userDataDir = mkdtempSync(join(tmpdir(), "hermes-ext-e2e-"));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium", // new headless supports extensions
    headless: process.env.HEADED !== "1",
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    viewport: { width: 1200, height: 800 },
  });
  let [sw] = context.serviceWorkers();
  sw ??= await context.waitForEvent("serviceworker");
  extensionId = new URL(sw.url()).host;
});

test.afterAll(async () => {
  await context?.close();
  await server?.stop();
  rmSync(userDataDir, { recursive: true, force: true });
});

const ok = (r: InvokeResult) => {
  expect(r.ok, JSON.stringify(r.result).slice(0, 500)).toBe(true);
  return r.result;
};
const refFor = (snapshot: string, needle: string) => {
  const line = snapshot.split("\n").find((l) => l.includes(needle));
  const m = line && /\[ref=(e\d+)\]/.exec(line);
  if (!m) throw new Error(`no ref for ${needle} in\n${snapshot}`);
  return m[1]!;
};

test("welcome page opens on install", async () => {
  await expect.poll(() => context.pages().some((p) => p.url().startsWith(`chrome-extension://${extensionId}/options.html?welcome=1`))).toBe(true);
});

let popup: Page;

test("options: choose a custom server; popup: connect, show code, open the app, approve", async () => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  // Self-hosted: the address field takes the keyboard, Enter looks the server up, and it is used only once it is trusted.
  await options.locator('input[name="server"][value="custom"]').check();
  await expect(options.locator("#custom-origin")).toBeFocused();
  await options.locator("#custom-origin").fill(base);
  await options.keyboard.press("Enter");
  await expect(options.locator("#server-host")).toHaveText(new URL(base).host);
  await expect(options.locator("#server-insecure")).toBeVisible(); // plain http
  await expect(options.locator("#server-trust-connect")).toBeFocused();
  await expect(options.locator("#status")).not.toContainText(new URL(base).host);
  await options.keyboard.press("Enter");
  await expect(options.locator("#server-note")).toHaveText(`Using ${new URL(base).host}.`);
  await options.locator("#device-name").fill("E2E Chrome");
  await options.locator("#device-name").dispatchEvent("change");
  await expect(options.locator("#saved")).toHaveText("Saved");
  await expect(options.locator("#status")).toContainText(new URL(base).host);
  await options.close();

  popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator("#connect")).toBeVisible();
  const appTab = context.waitForEvent("page", (p) => p.url().includes("/app/connect/browser"));
  await popup.locator("#connect").click();
  await expect(popup.locator("#pair-code")).toHaveText("WXYZ-2345");
  await expect(popup.locator("#status")).toContainText("Waiting for approval");
  const app = await appTab;
  expect(app.url()).toBe(`${base}/app/connect/browser?code=WXYZ-2345&name=E2E%20Chrome`);
  await expect(app.locator("#code")).toHaveText("WXYZ-2345");
  const pairing = [...server.pairings.values()][0]!;
  expect(pairing).toMatchObject({ name: "E2E Chrome", os: "chrome" });
  expect(pairing.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);

  // The user clicks Allow in the web app → POST /v1/nodes/pair/approve.
  const r = await app.evaluate(async (code) => (await fetch("/v1/nodes/pair/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) })).status, "WXYZ-2345");
  expect(r).toBe(200);
  await app.close();

  await server.until(() => server.registers.length > 0, 20_000, "node.register");
  expect(server.registers[0]).toMatchObject({ node_id: DEVICE_ID, name: "E2E Chrome", os: "chrome", caps: ["browser", "browser.chrome"], workspaces: [], coders: {}, policy: {} });
  await expect(popup.locator("#device-name")).toHaveText("E2E Chrome");
  await expect(popup.locator("#state")).toContainText("Vixi is ready");
});

let tab = "";

test("browser.open of an unreachable site fails with `unreachable` and leaves no tab behind", async () => {
  const before = ok(await server.invoke("browser.tabs")).tabs as Array<{ tab: string }>;
  const r = await server.invoke("browser.open", { url: "http://nonexistent-vixi-test.invalid/" });
  expect(r.ok).toBe(false);
  expect(r.result.error?.code).toBe("unreachable");
  const after = ok(await server.invoke("browser.tabs")).tabs as Array<{ tab: string }>;
  expect(after.length).toBe(before.length);
});

test("browser.tabs / open (Vixi AI group) / snapshot", async () => {
  const tabs = ok(await server.invoke("browser.tabs"));
  expect(tabs.browser).toBe("chrome");
  const list = tabs.tabs as Array<{ tab: string; url: string; hermes: boolean }>;
  expect(list.some((t) => t.url.startsWith(`chrome-extension://${extensionId}/popup.html`))).toBe(true);
  expect(typeof list[0]!.tab).toBe("string");

  const opened = ok(await server.invoke("browser.open", { url: `${pages}/test/form.html` }));
  tab = opened.tab as string;
  expect(opened).toMatchObject({ url: `${pages}/test/form.html`, title: "Hermes test form" });
  const after = ok(await server.invoke("browser.tabs"));
  expect((after.tabs as Array<{ tab: string; hermes: boolean; active: boolean }>).find((t) => t.tab === tab)).toMatchObject({ hermes: true, active: false });
  const group = await popup.evaluate(async (id) => {
    const t = await chrome.tabs.get(Number(id));
    return t.groupId >= 0 ? (await chrome.tabGroups.get(t.groupId)).title : null;
  }, tab);
  expect(group).toBe("Vixi");

  const snap = ok(await server.invoke("browser.snapshot", { tab }));
  const s = snap.snapshot as string;
  expect(snap).toMatchObject({ tab, title: "Hermes test form", truncated: false });
  expect(s).toContain('- heading "Test form" [level=1]');
  expect(s).toMatch(/- link "Second page" \[ref=e\d+\] -> \/test\/page2\.html/);
  expect(s).toMatch(/- textbox "Your name" \[ref=e\d+\] name=name value="placeholder" placeholder="Name"/);
  expect(s).toMatch(/- textbox "Secret" \[ref=e\d+\] type=password name=pw value="••••"/);
  expect(s).not.toContain("s3cret");
  expect(s).toMatch(/- combobox "Fruit" \[ref=e\d+\]/);
});

test("browser.click by ref uses trusted input", async () => {
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  const r = ok(await server.invoke("browser.click", { tab, ref: refFor(s, '"Say hello"') }));
  expect(r).toMatchObject({ clicked: true, url: `${pages}/test/form.html`, title: "Hermes test form" });
  const text = ok(await server.invoke("browser.text", { tab })).text as string;
  expect(text).toContain("Hello clicked trusted");
});

test("browser.type, press Enter, select, scroll", async () => {
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  const nameRef = refFor(s, '"Your name"');
  expect(ok(await server.invoke("browser.type", { tab, ref: nameRef, text: "Arad" }))).toEqual({ typed: true });
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "document.getElementById('name').value" }))).toEqual({ value: "Arad" });
  const keys = ok(await server.invoke("browser.evaluate", { tab, expression: "document.getElementById('keys').textContent" })).value as string;
  expect(keys).toContain("A* r* a* d*"); // real, trusted key events

  expect(ok(await server.invoke("browser.press", { tab, key: "Enter" }))).toMatchObject({ pressed: true });
  await expect.poll(async () => ok(await server.invoke("browser.text", { tab })).text).toContain("Submitted: Arad");

  // type with submit, without clearing
  ok(await server.invoke("browser.type", { tab, ref: nameRef, text: " H", clear: false, submit: true }));
  await expect.poll(async () => ok(await server.invoke("browser.text", { tab })).text).toContain("Submitted: Arad H");

  expect(ok(await server.invoke("browser.select", { tab, ref: refFor(s, '"Fruit"'), label: "Banana" }))).toEqual({ selected: "b" });
  expect(ok(await server.invoke("browser.text", { tab })).text).toContain("Fruit: b");

  const sc = ok(await server.invoke("browser.scroll", { tab, direction: "down" }));
  expect(sc.scroll_y as number).toBeGreaterThan(0);
  expect(sc.scroll_height as number).toBeGreaterThan(2000);
  const bottom = ok(await server.invoke("browser.scroll", { tab, direction: "bottom" }));
  expect(bottom.scroll_y as number).toBeGreaterThan(sc.scroll_y as number);
  ok(await server.invoke("browser.scroll", { tab, direction: "top" }));
});

test("AI cursor: rests in the corner with a status, glides to what Vixi clicks, ripples, returns to rest", async () => {
  // Screenshots of the states go to CURSOR_SHOTS (a scratch folder), never into the repo.
  const dir = process.env.CURSOR_SHOTS;
  const shot = async (page: Page, name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }); };
  const page = context.pages().find((p) => p.url().startsWith(`${pages}/test/form.html`))!;
  expect(page).toBeTruthy();
  await page.bringToFront(); // Playwright's own throwaway Chromium: a hidden tab would not paint the glide
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  await page.waitForTimeout(3300); // the snapshot's status faded: the next one starts from nothing

  // 1. A step that only reads: the cursor rests in the bottom-right corner with "Reading the page".
  ok(await server.invoke("browser.text", { tab }));
  await page.waitForTimeout(500);
  await shot(page, "1-rest-reading-the-page");

  // 2. A click: it glides from the corner to the button ("Clicking Say hello"), ripples, then returns to rest.
  const clicking = server.invoke("browser.click", { tab, ref: refFor(s, '"Say hello"') });
  await page.waitForTimeout(130);
  await shot(page, "2-glide-mid-way");
  await page.waitForTimeout(290);
  await shot(page, "3a-arrived-clicking-say-hello");
  await page.waitForTimeout(110);
  await shot(page, "3b-click-ripple-clicking-say-hello");
  const clicked = ok(await clicking);
  expect(clicked).toMatchObject({ clicked: true }); // the cursor layer is click-through: the real trusted click still landed
  expect(await page.evaluate(() => document.body.innerText)).toContain("Hello clicked trusted");
  await page.waitForTimeout(1100);
  await shot(page, "4-back-at-rest");

  // Hover and double click glide to their target too, with their own words.
  const hovering = server.invoke("browser.hover", { tab, ref: refFor(s, '"Send"') });
  await page.waitForTimeout(560);
  await shot(page, "4b-hovering-over-send");
  ok(await hovering);
  const dbl = server.invoke("browser.click", { tab, ref: refFor(s, '"Say hello"'), double: true });
  await page.waitForTimeout(520);
  await shot(page, "4c-double-clicking-say-hello");
  ok(await dbl);
  await page.waitForTimeout(1200);

  // 3. Typing and scrolling are statuses at rest (no mouse): the cursor stays in the corner.
  const nameRef = refFor(s, '"Your name"');
  ok(await server.invoke("browser.type", { tab, ref: nameRef, text: "Arad" }));
  await shot(page, "5-typing-in-your-name-at-rest");
  ok(await server.invoke("browser.type", { tab, ref: refFor(s, '"Secret"'), text: "s3cret-value" }));
  await shot(page, "6-typing-in-password-at-rest");
  ok(await server.invoke("browser.scroll", { tab, direction: "down" }));
  await shot(page, "7-scrolling-down-at-rest");
  ok(await server.invoke("browser.scroll", { tab, direction: "top" }));
  // A step that only looks at the page says what Vixi is doing; past ~4 s the words become "Still working…" (waiting stays "Waiting").
  const reading = server.invoke("browser.evaluate", { tab, expression: "new Promise((r) => setTimeout(() => r(1), 5600))" });
  await page.waitForTimeout(700);
  await shot(page, "8-checking-the-page");
  await page.waitForTimeout(4500);
  await shot(page, "9-still-working");
  await reading.catch(() => undefined);
  const waiting = server.invoke("browser.wait", { tab, text: "never-on-this-page", timeout_ms: 2500 });
  await page.waitForTimeout(900);
  await shot(page, "10-waiting-for-the-page");
  await waiting.catch(() => undefined);
  await page.waitForTimeout(3500);
  await shot(page, "11-faded-nothing-showing");

  // A narrow viewport: the corner is above the bar.
  await page.setViewportSize({ width: 390, height: 780 });
  ok(await server.invoke("browser.text", { tab }));
  await page.waitForTimeout(500);
  await shot(page, "12-narrow-rest-above-the-bar");
  await page.setViewportSize({ width: 1200, height: 800 });

  // The overlay answers a cursor message with the glide time, and goes away when asked.
  const probe = await popup.evaluate(async (id) => {
    const send = (m: object) => chrome.tabs.sendMessage(Number(id), { type: "vixi:overlay", ...m }, { frameId: 0 });
    const a = await send({ op: "cursor", x: 40, y: 40, action: "move", label: "probe" });
    const b = await send({ op: "cursor", x: 900, y: 600, action: "hover", label: "probe" });
    const c = await send({ op: "cursor-hide" });
    return { a, b, c };
  }, tab);
  expect(probe.a).toMatchObject({ ok: true });
  expect(probe.b.ms).toBeGreaterThanOrEqual(260);
  expect(probe.c).toMatchObject({ ok: true });
  // a typed password never appears in anything the page can see
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain("s3cret-value");
});

test("the bar: Stop never leaves, and does not move when Vixi goes quiet or the bar opens; one click stops", async () => {
  test.setTimeout(120_000);
  const page = context.pages().find((p) => p.url().startsWith(`${pages}/test/form.html`))!;
  await page.bringToFront();
  await page.mouse.move(10, 10);
  // The bar lives in a closed shadow root: only the debugger sees inside. Buttons that are tucked away have no box.
  const cdp = await context.newCDPSession(page);
  type N = { nodeId: number; nodeName: string; nodeValue?: string; attributes?: string[]; children?: N[]; shadowRoots?: N[] };
  const buttons = async () => {
    const { root } = (await cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: N };
    const out: Array<{ text: string; x: number; y: number }> = [];
    const walk = async (n: N, inBar: boolean) => {
      const here = inBar || !!n.attributes?.includes("data-vixi-overlay");
      if (here && n.nodeName === "BUTTON") {
        const box = await cdp.send("DOM.getBoxModel", { nodeId: n.nodeId }).catch(() => null);
        const q = box?.model.border;
        if (q) out.push({ text: n.children?.[0]?.nodeValue ?? "", x: (q[0]! + q[2]!) / 2, y: (q[1]! + q[5]!) / 2 });
      }
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) await walk(c, here);
    };
    await walk(root, false);
    return out;
  };
  ok(await server.invoke("browser.text", { tab }));
  // A few quiet seconds after it appeared the bar is small: the logo and Stop.
  await page.waitForTimeout(9300);
  const small = await buttons();
  expect(small.map((b) => b.text)).toEqual(["Stop"]);
  const stop = small[0]!;
  // 15 s after the last step the extension tells the (already small) bar that Vixi is idle: Stop does not move.
  await page.waitForTimeout(7500);
  const quiet = await buttons();
  expect(quiet.map((b) => b.text)).toEqual(["Stop"]);
  expect(Math.abs(quiet[0]!.x - stop.x)).toBeLessThan(1.5);
  // The pointer comes to Stop: the words and Take over return around it, Stop stays under the pointer, and the press is Stop.
  await page.mouse.move(stop.x, stop.y);
  await page.waitForTimeout(300);
  const open = await buttons();
  expect(open.map((b) => b.text)).toEqual(["Take over", "Stop"]);
  expect(Math.abs(open[1]!.x - stop.x)).toBeLessThan(1.5);
  await page.mouse.click(stop.x, stop.y);
  await expect.poll(async () => (await buttons()).map((b) => b.text)).toEqual(["Let Vixi continue", "Dismiss"]);
  expect((await server.invoke("browser.text", { tab })).result.error?.code).toBe("user_stopped");
  const resume = (await buttons())[0]!;
  await page.mouse.click(resume.x, resume.y);
  await expect.poll(async () => (await server.invoke("browser.text", { tab })).ok).toBe(true);
  await page.mouse.move(10, 10);
  await cdp.detach();
});

test("browser.screenshot returns a JPEG (viewport and full page) of a background tab", async () => {
  const shot = ok(await server.invoke("browser.screenshot", { tab }));
  expect(shot.mime).toBe("image/jpeg");
  const bytes = Buffer.from(shot.data as string, "base64");
  expect(bytes[0]).toBe(0xff);
  expect(bytes[1]).toBe(0xd8);
  expect((shot.data as string).length).toBeLessThanOrEqual(700_000);
  expect(shot.width).toBeGreaterThan(100);
  expect(shot.height).toBeGreaterThan(100);
  const full = ok(await server.invoke("browser.screenshot", { tab, full_page: true }));
  expect(full.height as number).toBeGreaterThan(shot.height as number);
});

test("browser.evaluate and browser.wait", async () => {
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "document.title" }))).toEqual({ value: "Hermes test form" });
  expect(ok(await server.invoke("browser.evaluate", { tab, expression: "Promise.resolve({a: [1, 2]})" }))).toEqual({ value: { a: [1, 2] } });
  const err = await server.invoke("browser.evaluate", { tab, expression: "throw new Error('boom')" });
  expect(err.ok).toBe(false);
  expect(err.result.error?.message).toContain("boom");

  // reload so the delayed paragraph appears again, then wait for it
  ok(await server.invoke("browser.navigate", { tab, action: "reload" }));
  const w = ok(await server.invoke("browser.wait", { tab, text: "Delayed content arrived", timeout_ms: 8000 }));
  expect(w.found).toBe(true);
  const miss = ok(await server.invoke("browser.wait", { tab, selector: "#never", timeout_ms: 400 }));
  expect(miss.found).toBe(false);
  const ms = ok(await server.invoke("browser.wait", { ms: 200 }));
  expect(ms.waited_ms as number).toBeGreaterThanOrEqual(190);
});

test("browser.navigate to a URL and back; activate", async () => {
  const n = ok(await server.invoke("browser.navigate", { tab, url: `${pages}/test/page2.html` }));
  expect(n).toMatchObject({ tab, url: `${pages}/test/page2.html`, title: "Second page" });
  const b = ok(await server.invoke("browser.navigate", { tab, action: "back" }));
  expect(b).toMatchObject({ url: `${pages}/test/form.html`, title: "Hermes test form" });
  const s = ok(await server.invoke("browser.snapshot", { tab })).snapshot as string;
  expect(s).toContain("Test form");
  expect(ok(await server.invoke("browser.activate", { tab }))).toMatchObject({ tab });
  const tabs = ok(await server.invoke("browser.tabs")).tabs as Array<{ tab: string; active: boolean }>;
  expect(tabs.find((t) => t.tab === tab)?.active).toBe(true);
});

test("errors: restricted_url, no_element, no_tab, unknown_tool", async () => {
  const tabs = ok(await server.invoke("browser.tabs")).tabs as Array<{ tab: string; url: string }>;
  const ext = tabs.find((t) => t.url.startsWith("chrome-extension://"))!;
  const r = await server.invoke("browser.snapshot", { tab: ext.tab });
  expect(r.result.error?.code).toBe("restricted_url");
  expect((await server.invoke("browser.click", { tab, ref: "e9999" })).result.error?.code).toBe("no_element");
  expect((await server.invoke("browser.snapshot", { tab: "999999" })).result.error?.code).toBe("no_tab");
  expect((await server.invoke("terminal", { command: "ls" })).result.error?.code).toBe("unknown_tool");
});

test("pause in the popup makes tools return paused", async () => {
  await popup.bringToFront();
  await popup.locator("label.switch").click();
  await expect(popup.locator("#pause")).toBeChecked();
  expect((await server.invoke("browser.tabs")).result.error?.code).toBe("paused");
  await popup.locator("label.switch").click();
  await expect(popup.locator("#pause")).not.toBeChecked();
  ok(await server.invoke("browser.tabs"));
});

test("browser.close", async () => {
  expect(ok(await server.invoke("browser.close", { tab }))).toMatchObject({ closed: true });
  const tabs = ok(await server.invoke("browser.tabs")).tabs as Array<{ tab: string }>;
  expect(tabs.some((t) => t.tab === tab)).toBe(false);
});


test("background only: open and a link's new tab never change the tab the user is looking at", async () => {
  const mine = await context.newPage();
  await mine.goto(`${pages}/test/page2.html`);
  await mine.bringToFront();
  const shown = () => popup.evaluate(async () => {
    const all = await chrome.tabs.query({ active: true });
    return all.map((t) => t.url);
  });
  const before = await shown();
  expect(before.some((u) => u?.endsWith("/test/page2.html"))).toBe(true);
  const opened = ok(await server.invoke("browser.open", { url: `${pages}/test/blank.html`, background: false }));
  expect(await shown()).toEqual(before);
  const snap = ok(await server.invoke("browser.snapshot", { tab: opened.tab }));
  const r = ok(await server.invoke("browser.click", { tab: opened.tab, ref: refFor(snap.snapshot as string, "Open in a new tab") }));
  const all = await popup.evaluate(async () => (await chrome.tabs.query({})).map((t) => [t.id, t.url, t.active, t.openerTabId]));
  expect((r.new_tabs as unknown[] | undefined)?.length, JSON.stringify({ r, all, opened: opened.tab })).toBe(1);
  await expect.poll(shown).toEqual(before);
  await mine.close();
});

test("reconnects by itself after the server drops the socket (cut line, 4002 sleeping, 4004 token expired)", async () => {
  for (const code of [undefined, 4002, 4004]) {
    const before = server.registers.length;
    const old = server.socket;
    server.drop(code);
    await server.until(() => server.socket !== null && server.socket !== old && server.registers.length > before, 30_000, `re-register after drop ${code ?? "cut"}`);
    await expect(popup.locator("#state")).toContainText("Vixi is ready");
    ok(await server.invoke("browser.tabs"));
  }
});

test("popup: the browser's name once, no extra words when connected, and Test connection", async () => {
  await expect(popup.locator("#device-name")).toHaveText("E2E Chrome");
  await expect(popup.locator("#next-step")).toHaveCount(0);
  await popup.locator("#test").click();
  await expect(popup.locator("#test")).toHaveText("Connection is working");
});

test("disconnect revokes the device and shows Connect again", async () => {
  // Asked in the popup itself: Cancel has the keyboard, the second press disconnects.
  await popup.locator("#disconnect").click();
  await expect(popup.locator("#disconnect-cancel")).toBeFocused();
  expect(server.requests).not.toContain(`DELETE /v1/devices/${DEVICE_ID}`);
  await popup.locator("#disconnect-yes").click();
  await expect(popup.locator("#connect")).toBeVisible();
  expect(server.requests).toContain(`DELETE /v1/devices/${DEVICE_ID}`);
  const stored = await popup.evaluate(async () => (await chrome.storage.local.get("tokens")).tokens ?? null);
  expect(stored).toBeNull();
});
