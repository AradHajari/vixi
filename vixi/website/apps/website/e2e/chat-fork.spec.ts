// Fork chat from here: the button is under each finished answer (never on your own message), forks through that answer with
// the preceding user message's stored id, opens the fork with an empty, focused composer. Branch/inherit are routed (the mock
// API has no branch route); workspace and project inheritance are proven in services/control/test/session-fork.test.ts.
import { mkdirSync } from "node:fs";
import { MOCK, expect, openSidebar, test } from "./fixtures";

test.skip(!MOCK, "mock API");
test.use({ allowConsole: [/status of 404/] });
const OUT = process.env.FORK_EVIDENCE;

test("fork under the second of three answers opens a chat that continues from it", async ({ appPage: page }, info) => {
  const asks = ["one", "two", "three"];
  for (const [i, t] of asks.entries()) {
    await page.getByLabel("Message Vixi").fill(t);
    await page.getByLabel("Message Vixi").press("Enter");
    await expect(page.getByTestId("assistant-text")).toHaveCount(i + 1, { timeout: 20_000 });
    await expect(page.getByTestId("turn-actions").last().locator("button").first()).toBeVisible();
  }
  const sid = new URL(page.url()).searchParams.get("s")!;
  // The stored transcript with ids, so the app can name the message the fork goes through.
  const rows = asks.flatMap((t, i) => [{ id: i * 2 + 1, role: "user", content: t, timestamp: 1000 + i * 10 }, { id: i * 2 + 2, role: "assistant", content: `answer ${i + 1}`, timestamp: 1001 + i * 10 }]);
  await page.route(new RegExp(`/sessions/${sid}/messages\\?`), (r) => r.fulfill({ json: { data: rows, pagination: { limit: 400, returned: rows.length, total: rows.length, offset: 0 } } }));
  let body: unknown = null;
  await page.route(/\/sessions\/[^/]+\/branch$/, (r) => { body = r.request().postDataJSON(); return r.fulfill({ status: 201, json: { session: { id: "fork_1", title: "Trip #2" }, text: "" } }); });
  await page.route(/\/v1\/sessions\/fork_1\/inherit$/, (r) => r.fulfill({ json: { sessionId: "fork_1", workspace: null, project: null } }));
  await page.route(/\/sessions\/fork_1\/messages\?/, (r) => r.fulfill({ json: { data: rows.slice(0, 4), pagination: { limit: 400, returned: 4, total: 4, offset: 0 } } }));

  await expect(page.getByTestId("fork-chat")).toHaveCount(3);
  await expect(page.getByTestId("branch-message")).toHaveCount(0);
  await page.getByTestId("user-text").nth(1).hover();
  await expect(page.getByTestId("edit-message").first()).toBeAttached();   // Edit stays on your message
  if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: `${OUT}/${info.project.name}-1-answers-with-fork.png` }); }

  const second = page.getByTestId("fork-chat").nth(1);
  await second.focus();
  await expect(second).toBeFocused();   // keyboard reachable
  await second.click();
  await expect.poll(() => body).toEqual({ message_id: 3, through: true });   // the 2nd turn's user message, answer included
  await expect.poll(() => new URL(page.url()).searchParams.get("s")).toBe("fork_1");
  await expect(page.getByTestId("assistant-text")).toHaveCount(2);   // two turns in the fork
  await expect(page.getByLabel("Message Vixi")).toHaveValue("");
  if (info.project.name !== "mobile") await expect(page.getByLabel("Message Vixi")).toBeFocused();   // a phone keeps its keyboard down
  if (OUT) await page.screenshot({ path: `${OUT}/${info.project.name}-2-fork-opened.png` });
  if (info.project.name === "mobile") await openSidebar(page);
});
