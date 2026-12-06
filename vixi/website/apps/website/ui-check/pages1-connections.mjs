// Connections screens for pages1.mjs: the list (empty, search, filter, connected) and every connect dialog.
// UI_OUT=<dir> node apps/website/ui-check/pages1.mjs desk|phone light|dark connections [list,oauth,token,device,telegram,qr,computer,browser,shopify,secret,connected,pair]
export async function run({ page, shot, step, go, API }) {
  // The app keeps its access token in memory: read it off a request so the script can seed through the mock API.
  let auth = null;
  page.on("request", (r) => { const h = r.headers().authorization; if (h) auth = h; });
  const call = (method, path, data) => page.request.fetch(API + path, { method, headers: { authorization: auth, "content-type": "application/json" }, data: data ?? {} });
  const open = async () => { await go("/app/connections", 1400); await page.evaluate(() => document.querySelector("vite-error-overlay")?.remove()); };
  const card = (id) => page.getByTestId(`conn-${id}`);
  const connect = async (id) => { await page.locator("#conn-search").fill(""); await card(id).scrollIntoViewIfNeeded(); await card(id).getByRole("button", { name: /^(Connect|Reconnect)$/ }).click(); await page.waitForTimeout(500); };
  const esc = async () => { await page.keyboard.press("Escape"); await page.waitForTimeout(350); };
  // A stand-in for the provider window, so the sign-in dialog can be held in each of its states.
  const fakePopup = (blocked) => page.evaluate((b) => { window.__pop = { closed: false, location: {}, close() { this.closed = true; } }; window.open = () => (b ? null : window.__pop); }, blocked);

  await step("list", async () => {
    await open(); await shot("c01-list");
    await page.locator(".pg-scroll").evaluate((el) => el.scrollTo(0, 1500)); await page.waitForTimeout(300); await shot("c02-list-scrolled");
    await page.locator(".pg-scroll").evaluate((el) => el.scrollTo(0, 0));
    await page.locator("#conn-search").fill("git"); await page.waitForTimeout(400); await shot("c03-search");
    await page.locator("#conn-search").fill("zzzz"); await page.waitForTimeout(400); await shot("c04-no-match");
    await page.locator("#conn-search").fill("");
    await page.getByTestId("conn-filter-messaging").click(); await page.waitForTimeout(500); await shot("c05-filter-messaging");
    await page.getByTestId("conn-filter-shopping").click(); await page.waitForTimeout(500); await shot("c06-filter-shopping");
  });

  await step("oauth", async () => {
    await open();
    await fakePopup(true); await connect("github"); await shot("c10-oauth-blocked"); await esc();
    await fakePopup(false); await connect("github"); await shot("c11-oauth-waiting");
    await page.evaluate(() => { window.__pop.closed = true; }); await page.waitForTimeout(2200); await shot("c12-oauth-abandoned"); await esc();
    await page.route("**/v1/connections/*/poll", (r) => r.fulfill({ json: { state: "not_connected", error: "access_denied" } }));
    await fakePopup(false); await connect("github"); await page.waitForTimeout(2000); await shot("c13-oauth-failed");
    await page.unroute("**/v1/connections/*/poll"); await page.getByTestId("oauth-wait").locator("xpath=ancestor::dialog").getByRole("button", { name: "Cancel" }).click(); await page.waitForTimeout(400);
    // Finish for real: the mock's provider page completes the flow, the dialog turns into the success state.
    await fakePopup(false); await connect("github");
    const href = await page.locator('[data-testid="oauth-wait"] a').getAttribute("href");
    await page.request.get(href);
    await page.getByTestId("connect-success").waitFor({ timeout: 6000 }); await page.waitForTimeout(700); await shot("c14-oauth-success");
    await page.waitForTimeout(2600);
  });

  await step("token", async () => {
    await open(); await connect("claude_code"); await shot("c20-token");
    await page.locator("#paste-token").fill("not-a-token"); await page.getByRole("button", { name: "Connect", exact: true }).last().click(); await page.waitForTimeout(700); await shot("c21-token-error");
    await page.locator("#paste-token").fill("sk-ant-oat01-" + "a".repeat(28)); await page.getByRole("button", { name: "Connect", exact: true }).last().click();
    await page.getByTestId("connect-success").waitFor({ timeout: 6000 }); await page.waitForTimeout(700); await shot("c22-token-success");
    await page.waitForTimeout(2600);
  });

  await step("device", async () => {
    await open(); await connect("codex"); await shot("c30-device-code");
    await page.locator('[data-testid="device-code"][data-state="connected"]').waitFor({ timeout: 8000 }); await page.waitForTimeout(700); await shot("c31-device-success");
    await page.waitForTimeout(1500);
  });

  await step("telegram", async () => {
    await open(); await connect("telegram"); await shot("c40-telegram");
    await page.getByTestId("telegram-connected").waitFor({ timeout: 10000 }); await page.waitForTimeout(700); await shot("c41-telegram-success"); await esc();
  });

  await step("qr", async () => {
    await open(); await connect("whatsapp"); await shot("c50-qr-waking");
    await page.locator('[data-testid="whatsapp-link"][data-status="qr"]').waitFor({ timeout: 15000 }).catch(() => {}); await page.waitForTimeout(500); await shot("c51-qr");
    await page.getByTestId("whatsapp-connected").waitFor({ timeout: 15000 }).then(async () => { await page.waitForTimeout(700); await shot("c52-qr-success"); }).catch(() => {});
    await esc();
  });

  await step("computer", async () => {
    await open(); await connect("computers"); await shot("c60-computer");
    await page.locator(".cn-more > summary").click(); await page.locator("#pair-code").fill("ABCD-2345"); await page.getByRole("button", { name: "Approve computer" }).click(); await page.waitForTimeout(900); await shot("c61-computer-code-error"); await esc();
  });

  await step("browser", async () => {
    await open(); await connect("chrome"); await shot("c70-browser-chrome"); await esc();
    await connect("safari"); await shot("c71-browser-safari"); await esc();
  });

  await step("shopify", async () => {
    await open(); await connect("shopify"); await shot("c80-shopify");
    await page.locator("#shopify-shop").fill("not a store!"); await page.waitForTimeout(300); await shot("c81-shopify-invalid");
    await page.locator("#shopify-shop").fill("acme"); if (await page.getByTestId("shopify-use-token").count()) await page.getByTestId("shopify-use-token").click(); await page.waitForTimeout(400); await shot("c82-shopify-token");
    await page.locator("#shopify-token").fill("shpat_bad_token_123"); await page.getByTestId("shopify-connect-store").click(); await page.waitForTimeout(900); await shot("c83-shopify-error"); await esc();
  });

  await step("secret", async () => {
    await open(); await connect("trello"); await page.waitForTimeout(400); await shot("c90-api-key"); await esc();
  });

  await step("connected", async () => {
    await open();
    if (!(await card("github").getByTestId("conn-disconnect").count())) { await fakePopup(false); await connect("github"); await page.request.get(await page.locator('[data-testid="oauth-wait"] a').getAttribute("href")); await page.waitForTimeout(4500); }
    for (const id of ["site_logins", "trello", "home_assistant"]) await call("POST", `/v1/connections/${id}/complete`);
    await open(); await shot("c95-connected");
    if (await page.getByTestId("conn-permissions").count()) { await page.getByTestId("conn-permissions").first().click(); await page.waitForTimeout(500); await shot("c96-permissions"); await esc(); }
    await page.getByTestId("conn-manage").click(); await page.waitForTimeout(700); await shot("c97-site-logins"); await esc();
    await card("github").getByTestId("conn-disconnect").click(); await page.waitForTimeout(500); await shot("c98-disconnect"); await esc();
  });

  await step("pair", async () => {
    await open();
    const r = await page.request.post(API + "/__mock/pair", { data: { os: "chrome", name: "Chrome on MacBook" } });
    const code = (await r.json().catch(() => ({}))).code;
    if (code) {
      await go(`/app/connect/browser?code=${code}`, 1300); await shot("c100-pair-allow");
      await page.getByRole("button", { name: "Allow" }).click(); await page.waitForTimeout(1300); await shot("c101-pair-done");
    }
    await go("/app/connect/browser?code=ZZZZ-9999", 1300); await shot("c102-pair-invalid");
  });
}
