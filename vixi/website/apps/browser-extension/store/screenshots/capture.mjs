// Step 1 of the Chrome Web Store screenshots: drives the REAL built extension (dist/, production settings) in
// headless Chromium against a local stand-in for Vixi AI (fake-vixi.mjs) and saves raw 2x captures of its UI:
// popup states, the in-page indicator on demo sites, the options page. compose.mjs lays them out at 1280x800.
//
//   pnpm --filter ./apps/browser-extension build && node apps/browser-extension/store/screenshots/capture.mjs [rawDir]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { FakeVixi } from "./fake-vixi.mjs";

const DIST = fileURLToPath(new URL("../../dist", import.meta.url));
const RAW = process.argv[2] ?? join(tmpdir(), "vixi-store-shots-raw");
mkdirSync(RAW, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 20_000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await wait(100);
  }
};
const ok = (r, what) => {
  if (!r?.ok) throw new Error(`${what} failed: ${JSON.stringify(r?.result).slice(0, 400)}`);
  return r.result;
};
const refFor = (snapshot, needle) => {
  const line = snapshot.split("\n").find((l) => l.includes(needle));
  const m = line && /\[ref=(e\d+)\]/.exec(line);
  if (!m) throw new Error(`no ref for ${needle} in\n${snapshot}`);
  return m[1];
};

const server = new FakeVixi();
const port = await server.start();
const userDataDir = mkdtempSync(join(tmpdir(), "vixi-store-shots-profile-"));
const hosts = ["tavix.dev", "*.tavix.dev", "*.example"].map((h) => `MAP ${h} 127.0.0.1:${port}`).join(",");
const ctx = await chromium.launchPersistentContext(userDataDir, {
  channel: "chromium", // new headless: runs extensions
  headless: process.env.HEADED !== "1",
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, `--host-resolver-rules=${hosts}`, "--ignore-certificate-errors"],
  ignoreHTTPSErrors: true,
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
  reducedMotion: "reduce", // steady frames: no rise / breathe animation mid-capture
  locale: "en-US",
  colorScheme: "light",
});

try {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  const extId = new URL(sw.url()).host;
  const ext = (p) => `chrome-extension://${extId}/${p}`;
  await until(async () => ctx.pages().some((p) => p.url().startsWith(ext("options.html?welcome=1"))), "welcome page");
  for (const p of ctx.pages()) await p.close();

  const save = (name, buf) => writeFileSync(join(RAW, `${name}.png`), buf);

  // ---------------------------------------------------------------- popup: not connected → code → ready
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 360, height: 700 });
  await popup.goto(ext("popup.html"));
  const shootPopup = async (name, page = popup) => {
    await wait(250);
    const h = await page.evaluate(() => Math.ceil(document.querySelector("main").getBoundingClientRect().height));
    save(name, await page.screenshot({ clip: { x: 0, y: 0, width: 360, height: h } }));
  };
  await popup.locator("#connect").waitFor();
  await shootPopup("popup-unpaired");

  const approvalTab = ctx.waitForEvent("page", (p) => p.url().includes("/app/connect/browser"));
  await popup.locator("#connect").click();
  await popup.locator("#pair-code").waitFor();
  await shootPopup("popup-pairing");
  await (await approvalTab).close();
  server.approve();
  await until(async () => (await popup.locator("#state").textContent())?.includes("Vixi is ready"), "Vixi is ready");
  await until(async () => server.registered, "node.register");
  await shootPopup("popup-ready");

  // The demo sites at the size they are shown at (compose.mjs); the pill sits at the bottom centre of the tab.
  const PAGE = { width: 920, height: 580 };
  const PILL = { x: 200, y: PAGE.height - 88, width: PAGE.width - 400, height: 88 };
  const pushOverlay = (tab) => sw.evaluate((id) => globalThis.hermes.vixi.pushOverlay(id), Number(tab));
  const pageFor = (needle) => until(async () => ctx.pages().find((p) => p.url().includes(needle)), needle);

  // ---------------------------------------------------------------- demo 1: booking a table (light)
  const reserve = ok(await server.invoke("browser.open", { url: "https://osterialumen.example/reserve" }), "open reserve");
  const rTab = reserve.tab;
  const rPage = await pageFor("osterialumen.example");
  await rPage.setViewportSize(PAGE);
  await wait(300);
  let snap = ok(await server.invoke("browser.snapshot", { tab: rTab }), "snapshot").snapshot;
  ok(await server.invoke("browser.click", { tab: rTab, ref: refFor(snap, '"Friday 21"') }), "click day");
  ok(await server.invoke("browser.select", { tab: rTab, ref: refFor(snap, 'combobox "Guests"'), label: "4 guests" }), "select guests");
  ok(await server.invoke("browser.click", { tab: rTab, ref: refFor(snap, '"7:30 PM"') }), "click time");
  ok(await server.invoke("browser.type", { tab: rTab, ref: refFor(snap, '"Requests"'), text: "Window table if possible. One of us is vegetarian." }), "type notes");
  await pushOverlay(rTab);
  await wait(400);
  save("page-reserve-active", await rPage.screenshot());
  console.log("reserve form bottom", await rPage.evaluate(() => Math.round(document.querySelector("form").getBoundingClientRect().bottom)));

  // The popup while a call runs on that tab: "Vixi is using <tab title>".
  const longCall = server.invoke("browser.wait", { tab: rTab, selector: "#never-there", timeout_ms: 6000 });
  await until(async () => (await popup.locator("#activity").textContent())?.includes("Osteria"), "activity row");
  await shootPopup("popup-active");
  await longCall;

  // The pill's three states, close up on a plain page (the user's Take over / Stop buttons, pressed through the worker).
  const blank = ok(await server.invoke("browser.open", { url: "https://blank.example/" }), "open blank");
  const bPage = await pageFor("blank.example");
  await bPage.setViewportSize(PAGE);
  ok(await server.invoke("browser.text", { tab: blank.tab }), "read blank");
  await pushOverlay(blank.tab);
  await wait(400);
  save("pill-active", await bPage.screenshot({ clip: PILL }));
  await sw.evaluate((id) => globalThis.hermes.vixi.takeover(id), Number(blank.tab));
  await wait(500);
  save("pill-takeover", await bPage.screenshot({ clip: PILL }));
  await sw.evaluate((id) => globalThis.hermes.vixi.stop(id), Number(blank.tab));
  await wait(500);
  save("pill-stopped", await bPage.screenshot({ clip: PILL }));
  await sw.evaluate((id) => globalThis.hermes.vixi.handback(id), Number(blank.tab));

  // ---------------------------------------------------------------- demo 2: flight check-in (dark site, dark Chrome)
  const checkin = ok(await server.invoke("browser.open", { url: "https://orbitair.example/check-in" }), "open check-in");
  const cTab = checkin.tab;
  const cPage = await pageFor("orbitair.example");
  await cPage.setViewportSize(PAGE);
  await wait(300);
  snap = ok(await server.invoke("browser.snapshot", { tab: cTab }), "snapshot").snapshot;
  ok(await server.invoke("browser.click", { tab: cTab, ref: refFor(snap, '"Seat 14A, window"') }), "click seat");
  console.log("check-in panels bottom", await cPage.evaluate(() => Math.round(document.querySelector("main").getBoundingClientRect().bottom)));
  await pushOverlay(cTab);
  await wait(400);
  save("page-checkin-active", await cPage.screenshot());

  await popup.emulateMedia({ colorScheme: "dark" });
  const longCall2 = server.invoke("browser.wait", { tab: cTab, selector: "#never-there", timeout_ms: 6000 });
  await until(async () => (await popup.locator("#activity").textContent())?.includes("Orbit"), "activity row (dark)");
  await shootPopup("popup-active-dark");
  await longCall2;
  await popup.emulateMedia({ colorScheme: "light" });

  // ---------------------------------------------------------------- paused
  await popup.locator("label.switch").click();
  await until(async () => (await popup.locator("#state").textContent())?.includes("Paused"), "paused");
  await shootPopup("popup-paused");
  await popup.locator("label.switch").click();
  await until(async () => (await popup.locator("#state").textContent())?.includes("ready"), "resumed");

  // ---------------------------------------------------------------- options page
  const options = await ctx.newPage();
  await options.setViewportSize({ width: 624, height: 760 }); // the page's column (592) plus a margin
  await options.goto(ext("options.html"));
  await options.locator("#state").waitFor();
  await wait(300);
  // Down to the Connection section's Disconnect button.
  const optH = await options.evaluate(() => Math.ceil(document.querySelector("#disconnect").getBoundingClientRect().bottom + 32));
  save("options", await options.screenshot({ clip: { x: 0, y: 0, width: 624, height: optH } }));
  await options.emulateMedia({ colorScheme: "dark" });
  await wait(300);
  save("options-dark", await options.screenshot({ clip: { x: 0, y: 0, width: 624, height: optH } }));

  console.log(`raw captures in ${RAW}`);
} finally {
  await ctx.close();
  await server.stop();
  rmSync(userDataDir, { recursive: true, force: true });
}
