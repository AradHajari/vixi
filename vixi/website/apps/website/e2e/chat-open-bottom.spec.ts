// Opening an existing chat shows its history already at the bottom, in one piece: no scroll ramp from the top, no
// progressive rows, no jump (owner report 2026-11-23: "the pre-existing context streams; it should show fully, not
// scroll to the bottom"; real app: skeleton at the top and the composer mid-screen, then a jump). Opens a stored chat from the
// sidebar (a switch) with a slow history read; a rAF sampler records the thread's scrollTop and whether the
// last row is visible on every frame from the moment the first row is painted; a 4x CPU throttle stands in for a phone.
import { mkdirSync, writeFileSync } from "node:fs";
import { MOCK, expect, openSidebar, test } from "./fixtures";

test.skip(!MOCK, "mock API");
test.use({ allowConsole: [/status of 404/] });

const OUT = process.env.CHAT_OPEN_EVIDENCE;

/** A long stored transcript: prose, code, a table, math, an image, tool rows. */
function history(n: number): unknown[] {
  const rows: unknown[] = [];
  const t0 = Date.now() / 1000 - n * 60;
  for (let i = 0; i < n; i++) {
    const ts = t0 + i * 60;
    rows.push({ id: i * 3 + 1, role: "user", content: `Question ${i}: how does item ${i} work?`, timestamp: ts });
    if (i % 6 === 2) {
      rows.push({ id: i * 3 + 2, role: "assistant", content: "", timestamp: ts + 1, tool_calls: [{ id: `c${i}`, type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: `echo ${i}` }) } }] });
      rows.push({ id: i * 3 + 3, role: "tool", tool_name: "terminal", tool_call_id: `c${i}`, content: JSON.stringify({ output: ` 1: ${i}\n 2: ok`, exit_code: 0 }), timestamp: ts + 2 });
    }
    const md = [
      `Answer ${i}. Here is a **summary** of item ${i} with a formula $e^{i\\pi}+1=0$ and some more words to wrap over lines on a narrow screen.`,
      i % 4 === 0 ? "```python\ndef f(x):\n    return x * 2\n\nprint(f(21))\n```" : "",
      i % 5 === 0 ? "| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |" : "",
      i % 7 === 0 ? "$$\\int_0^1 x^2\\,dx = \\tfrac13$$" : "",
      i % 9 === 0 ? "![chart](data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='480' height='240'><rect width='480' height='240' fill='%23888'/></svg>)" : "",
      i === n - 1 ? "LAST-ROW-MARKER done." : "",
    ].filter(Boolean).join("\n\n");
    rows.push({ id: i * 3 + 4, role: "assistant", content: md, timestamp: ts + 3 });
  }
  return rows;
}

type F = { t: number; top: number; gap: number; rows: number; lastVisible: boolean; comp: number; skel: boolean; center: boolean };

for (const scheme of ["dark", "light"] as const) {
  test(`opening a long chat from the sidebar lands at the bottom at once (${scheme})`, async ({ appPage: page, browserName }, info) => {
    test.skip(browserName !== "chromium", "CDP");
    await page.emulateMedia({ colorScheme: scheme });
    const send = async (t: string, n: number) => {
      await page.goto("/app");
      await page.getByLabel("Message Vixi").fill(t);
      await page.getByLabel("Message Vixi").press("Enter");
      await expect(page.getByTestId("assistant-text")).toHaveCount(n, { timeout: 20_000 });
    };
    await send("hello", 1);
    await send("second", 1);
    const rows = history(230);
    await page.route(/\/sessions\/[^/]+\/messages\?/, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const off = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
      const page_ = rows.slice(Math.max(0, rows.length - 400 - off), rows.length - off);
      await new Promise((r) => setTimeout(r, 700)); // a slow read: the loading phase must already be in its final geometry
      await route.fulfill({ json: { data: page_, pagination: { limit: 400, returned: page_.length, total: rows.length, offset: off } } });
    });
    await page.goto("/app"); // a cold start: no remembered transcripts
    await expect(page.getByLabel("Message Vixi")).toBeVisible();
    await page.waitForTimeout(1500); // the composer settles
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    if (info.project.name === "mobile") await openSidebar(page);
    const target = page.getByTestId("sessions").filter({ visible: true }).getByText("hello", { exact: true }).first();
    await expect(target).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as { __f: unknown[] };
      w.__f = [];
      const t0 = performance.now();
      const tick = () => {
        const el = document.querySelector<HTMLElement>('[data-testid="messages"]');
        const c = document.querySelector<HTMLElement>('form.cmp');
        const n = document.querySelectorAll('[data-testid="messages"] ol > li').length;
        const last = [...document.querySelectorAll('[data-testid="assistant-text"]')].at(-1);
        const r = last?.getBoundingClientRect(), s = el?.getBoundingClientRect();
        w.__f.push({ t: performance.now() - t0, top: el ? Math.round(el.scrollTop) : -1, gap: el ? Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) : -1, rows: n, lastVisible: !!r && !!s && r.bottom > s.top && r.top < s.bottom, comp: c ? Math.round(c.getBoundingClientRect().top) : -1, skel: !!document.querySelector('[data-testid="messages"] .skel'), center: !!document.querySelector(".ct-center") });
        if (performance.now() - t0 < 3500) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await target.click();
    await expect(page.getByText("LAST-ROW-MARKER").first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2800);
    const frames = await page.evaluate(() => (window as unknown as { __f: F[] }).__f);
    if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(`${OUT}/frames-${info.project.name}-${scheme}.json`, JSON.stringify(frames)); await page.screenshot({ path: `${OUT}/open-${info.project.name}-${scheme}.png` }); }
    const finalComp = frames.at(-1)!.comp;
    // Final geometry from the first frame: composer docked at the bottom, never the empty-chat centre layout.
    // (The click frame itself, before the app reacts, still shows the chat we came from.)
    const first = frames.findIndex((f) => f.skel || f.rows > 3); // before this the app has not reacted to the click yet
    const opening = frames.slice(first);
    expect(opening.filter((f) => f.center).length, "frames in the empty-chat centred layout while opening").toBe(0);
    const moved = opening.filter((f) => f.comp >= 0 && Math.abs(f.comp - finalComp) > 8);
    expect(moved.length, `composer moved: ${JSON.stringify(moved.slice(0, 3))} final ${finalComp}`).toBe(0);
    // With history on screen: always at the bottom, last row visible, no ramp, no rows added afterwards.
    const shown = frames.filter((f) => f.rows > 3);
    expect(shown.length).toBeGreaterThan(5);
    const away = shown.filter((f) => f.gap > 24);
    expect(away.length, `frames away from the bottom: ${JSON.stringify(away.slice(0, 5))}`).toBe(0);
    expect(shown.filter((f) => !f.lastVisible).length, "frames with the last row out of view").toBe(0);
    expect(Math.max(...shown.map((f) => f.rows)) - shown[0]!.rows, "rows added after first paint").toBeLessThanOrEqual(1);
  });
}
