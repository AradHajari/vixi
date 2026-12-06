// Re-opening a chat whose run is in flight while Vixi (the on-device runner) is still reconnecting (owner report 2026-11-23):
// the history read answers 503 instance_unavailable ("your Vixi did not come up in time"). The pane must stay in a calm
// "Waking Vixi…" state (no red banner), read again by itself, and then show the rows. At no point may the message pane be
// empty (no rows, no skeleton, no waking line, no error, no hero) for more than 100 ms while the history exists.
import { mkdirSync, writeFileSync } from "node:fs";
import { MOCK, expect, openSidebar, test } from "./fixtures";

test.skip(!MOCK, "mock API");
test.use({ allowConsole: [/status of (404|503)|Failed to load resource|^http 503 GET .*\/messages/] });

const OUT = process.env.WAKE_EVIDENCE;

/** A recorded long chat: many turns, each with a folded group of 27 tool steps and a big markdown table. */
function history(turns: number): unknown[] {
  const rows: unknown[] = [];
  let id = 1;
  const t0 = Date.now() / 1000 - turns * 600;
  for (let i = 0; i < turns; i++) {
    const ts = t0 + i * 600;
    rows.push({ id: id++, role: "user", content: `Find product ${i} at three shops and compare`, timestamp: ts });
    const calls = Array.from({ length: 27 }, (_, k) => ({ id: `c${i}_${k}`, type: "function", function: { name: k % 3 ? "browser_click" : "web_search", arguments: JSON.stringify(k % 3 ? { ref: `e${k}` } : { query: `product ${i} price ${k}` }) } }));
    rows.push({ id: id++, role: "assistant", content: "", timestamp: ts + 1, tool_calls: calls });
    for (const c of calls) rows.push({ id: id++, role: "tool", tool_name: c.function.name, tool_call_id: c.id, content: JSON.stringify({ output: "ok " + c.id }), timestamp: ts + 2 });
    const table = ["| shop | model | price | stock | notes |", "|---|---|---|---|---|", ...Array.from({ length: 14 }, (_, r) => `| Shop ${r} | ER-GB60-${i}-${r} | $${100 + r * 7} | ${r % 2 ? "in stock" : "sold out"} | a fairly long note about row ${r} that wraps on narrow screens |`)].join("\n");
    rows.push({ id: id++, role: "assistant", content: `Here is what I found for product ${i}.\n\n${table}\n\n${i === turns - 1 ? "LAST-ROW-MARKER" : ""}`, timestamp: ts + 5 });
  }
  return rows;
}

type F = { top: number; sh: number; t: number; rows: number; visible: number; skel: boolean; waking: boolean; err: boolean; hero: boolean; h: number };

test("a resumed chat that meets 503 instance_unavailable waits calmly, then shows rows; the pane is never blank", async ({ appPage: page, browserName }, info) => {
  test.skip(browserName !== "chromium", "CDP sampler");
  await page.goto("/app");
  await page.getByLabel("Message Vixi").fill("hello");
  await page.getByLabel("Message Vixi").press("Enter");
  await expect(page.getByTestId("assistant-text")).toHaveCount(1, { timeout: 20_000 });
  // A second chat, so there is something to switch to.
  await page.goto("/app");
  // The second chat has a run in flight (the mock plays "think ... long" for several seconds) when the app is reopened.
  await page.getByLabel("Message Vixi").fill("think long story");
  await page.getByLabel("Message Vixi").press("Enter");
  await expect(page.getByTestId("sessions").filter({ visible: true }).getByText("think long story")).toBeVisible({ timeout: 20_000 });

  const rows = history(24);
  let reads = 0, unavailable = 0;
  await page.route(/\/sessions\/[^/]+\/messages\?/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const off = new URL(route.request().url()).searchParams.get("offset");
    if (off && off !== "0") return route.continue();
    reads++;
    if (reads <= 3) { unavailable++; return route.fulfill({ status: 503, headers: { "retry-after": "1", "content-type": "application/json" }, json: { ok: false, error: { code: "instance_unavailable", message: "your Vixi did not come up in time" } } }); }
    await new Promise((r) => setTimeout(r, 300));
    await route.fulfill({ json: { data: rows, pagination: { limit: 400, returned: rows.length, total: rows.length, offset: 0 } } });
  });

  await page.goto("/app"); // cold start: no remembered transcripts
  await expect(page.getByLabel("Message Vixi")).toBeVisible();
  if (info.project.name === "mobile") await openSidebar(page);
  await page.evaluate(() => {
    const w = window as unknown as { __f: unknown[] };
    w.__f = [];
    const t0 = performance.now();
    const tick = () => {
      const el = document.querySelector<HTMLElement>('[data-testid="messages"]');
      const r = el?.getBoundingClientRect();
      const lis = [...document.querySelectorAll<HTMLElement>('[data-testid="messages"] ol > li')];
      const visible = lis.filter((l) => { const b = l.getBoundingClientRect(); return !!r && b.height > 0 && b.bottom > r.top && b.top < r.bottom && getComputedStyle(l).visibility !== "hidden" && Number(getComputedStyle(l).opacity) > 0.05; }).length;
      w.__f.push({ top: el ? Math.round(el.scrollTop) : -1, sh: el ? el.scrollHeight : -1, t: performance.now() - t0, rows: lis.length, visible, skel: !!document.querySelector('[data-testid="messages"] .skel'), waking: !!document.querySelector('[data-testid="chat-waking"]'), err: !!document.querySelector('[data-testid="messages"] [role="alert"]'), hero: !!document.querySelector(".ct-center"), h: r ? Math.round(r.height) : -1 });
      if (performance.now() - t0 < 14000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const target = page.getByTestId("sessions").filter({ visible: true }).getByText("think long story").first();
  await expect(target).toBeVisible({ timeout: 20_000 });
  await target.click();
  await expect(page.getByText("LAST-ROW-MARKER").first()).toBeVisible({ timeout: 25_000 });
  // Switch away and back while it settles.
  await page.getByTestId("sessions").filter({ visible: true }).getByText("hello", { exact: true }).first().click();
  await page.waitForTimeout(600);
  await page.getByTestId("sessions").filter({ visible: true }).getByText("think long story").first().click();
  await expect(page.getByText("LAST-ROW-MARKER").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  const frames = await page.evaluate(() => (window as unknown as { __f: F[] }).__f);
  if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(`${OUT}/frames-${info.project.name}.json`, JSON.stringify(frames)); await page.screenshot({ path: `${OUT}/resumed-${info.project.name}.png` }); }

  expect(unavailable, "the 503s were really served").toBe(3);
  // No red banner at any time while Vixi was only waking.
  expect(frames.filter((f) => f.err).length, "frames with the error banner").toBe(0);
  expect(frames.some((f) => f.waking), "the calm waking line was shown").toBe(true);
  // Blank pane: no visible row, no skeleton, no waking line, no error, no empty-chat hero, for more than 100 ms.
  let blankSince = -1, worst = 0;
  const first = frames.findIndex((f) => f.skel || f.waking || f.rows > 0);
  for (const f of frames.slice(Math.max(0, first))) {
    const blank = f.visible === 0 && !f.skel && !f.waking && !f.err && !f.hero;
    if (blank) { if (blankSince < 0) blankSince = f.t; worst = Math.max(worst, f.t - blankSince); } else blankSince = -1;
  }
  expect(worst, `longest blank pane stretch (ms): ${worst}`).toBeLessThanOrEqual(100);
  expect(frames.at(-1)!.visible).toBeGreaterThan(0);
});
