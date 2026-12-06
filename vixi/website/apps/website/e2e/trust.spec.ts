// Trust center (/trust) for Vixi AI for Work: protections, where data lives, subprocessors, the compliance roadmap with
// honest Planned labels, documents on request, vulnerability reporting, and the links to it from /security, /teams
// and the footer. Desktop and mobile screenshots go to evidence/ENT-E4.3/.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, isMobile, shot, test } from "./fixtures";

const SECTIONS = ["protect", "where", "subprocessors", "integrations", "roadmap", "documents", "report"];
const PACK = /^mailto:sales@tavix\.dev\?subject=Security%20review%20pack%20for%20Vixi%20AI%20for%20Work$/;

async function noOverflow(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, "no horizontal scroll").toBeLessThanOrEqual(0);
}

async function scrollThrough(page: Page) {
  const h = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < h; y += 700) { await page.evaluate((v) => window.scrollTo(0, v), y); await page.waitForTimeout(40); }
  await page.evaluate(() => window.scrollTo(0, 0));
}

test.describe("Trust center", () => {
  test("/trust: every section, the controls, subprocessors and Planned labels", async ({ page }, info) => {
    const res = await page.goto("/trust");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle(/Trust center/);
    await expect(page.getByRole("heading", { level: 1, name: "How Vixi AI for Work protects company data." })).toBeVisible();
    for (const id of SECTIONS) await expect(page.locator(`#${id}`), `#${id}`).toHaveCount(1);
    await expect(page.locator("main")).not.toContainText(/Hermes/i);

    // The controls the security team asks about.
    const protect = page.locator("#protect");
    for (const title of ["Two-key access", "Need-to-know hints", "Private channels", "SSO and SCIM included", "A separate sandbox for each person",
      "Teammates have their own identity", "Scoped, time-boxed delegation", "Approvals based on risk", "Outside content raises the bar",
      "DLP on actions and model prompts", "Browser domain policy", "Kill switch", "Audit log with evidence", "Export to your tools", "Retention",
      "Legal hold", "No training on your data", "Encryption in transit", "Encryption at rest"]) {
      await expect(protect.getByText(title, { exact: true }), title).toBeVisible();
    }
    await expect(protect).toContainText("Amazon Bedrock does not train models on your inputs.");
    await expect(protect).toContainText("AES-256-GCM");

    // Where data lives today, and who processes it.
    await expect(page.locator("#where")).toContainText("Hetzner, Falkenstein, Germany");
    await expect(page.locator("#where")).toContainText("Amazon Bedrock, United States");
    const subs = page.locator("#subprocessors tbody tr");
    await expect(subs).toHaveCount(6);
    for (const [vendor, status] of [["Hetzner Online", "In use"], ["Amazon Web Services (Amazon Bedrock)", "In use"], ["Cloudflare", "In use"], ["Stripe", "Pending"], ["Resend", "Pending"], ["Expo", "Pending"]]) {
      await expect(subs.filter({ hasText: vendor }), vendor).toContainText(status);
    }
    const ints = page.locator("#integrations li");
    await expect(ints).toHaveCount(4);
    await expect(ints.filter({ hasText: "Recall.ai" })).toContainText("Pending");

    // Roadmap: nothing that isn't live is shown as live.
    const roadmap = page.locator("#roadmap li");
    await expect(roadmap).toHaveCount(10);
    for (const name of ["SOC 2 Type I", "SOC 2 Type II", "ISO 27001", "Your own keys (BYOK)", "Choice of region", "HIPAA", "Independent penetration test"]) {
      await expect(roadmap.filter({ has: page.getByRole("heading", { name, exact: true }) }), name).toContainText("Planned");
    }
    await expect(page.locator("main")).not.toContainText(/SOC 2 (Type I|Type II)? ?(certified|compliant)/i);

    // Documents are on request; the review pack opens an email to sales.
    await expect(page.locator("#documents li")).toHaveCount(3);
    await expect(page.locator("#documents")).toContainText("On request");
    const packs = page.locator("a[data-trust-pack]");
    await expect(packs).toHaveCount(3);
    for (const a of await packs.all()) await expect(a).toHaveAttribute("href", PACK);
    await expect(page.locator("#report").getByRole("link", { name: "security@tavix.dev" })).toHaveAttribute("href", "mailto:security@tavix.dev");

    await noOverflow(page);
    await shot(page, "ENT-E4.3", "trust-top", info);
    await page.locator("#subprocessors").scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await page.locator("#subprocessors").screenshot({ path: evidencePath("trust-subprocessors", info.project.name) });
  });

  test("/trust settled page (reduced motion): full-page screenshot, light and dark", async ({ browser }, info) => {
    for (const theme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({ ...(isMobile(info) ? { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: { width: 1360, height: 860 } }), reducedMotion: "reduce", baseURL: info.project.use.baseURL });
      await ctx.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch { /* blocked */ } }, theme);
      const page = await ctx.newPage();
      await page.goto("/trust");
      await page.waitForLoadState("networkidle");
      await scrollThrough(page);
      await page.waitForTimeout(300);
      await noOverflow(page);
      await shot(page, "ENT-E4.3", `trust-full-${theme}`, info, { fullPage: true });
      await ctx.close();
    }
  });

  test("links to /trust from /security, /enterprise and the footer", async ({ page }) => {
    await page.goto("/security");
    await page.locator("#work").getByRole("link", { name: "Open the trust center" }).click();
    await expect(page).toHaveURL(/\/trust$/);
    await page.goto("/enterprise");
    // The chaptered /enterprise page: the Comply chapter links the security details and the trust center; pricing repeats the trust link.
    await expect(page.locator("#comply").getByRole("link", { name: "Trust center and subprocessors" })).toHaveAttribute("href", "/trust");
    await expect(page.locator("#comply").getByRole("link", { name: "Security and compliance details" })).toHaveAttribute("href", "/enterprise/security");
    await expect(page.locator("#pricing").getByRole("link", { name: "Trust center and subprocessors" })).toHaveAttribute("href", "/trust");
    await expect(page.locator("footer").getByRole("link", { name: "Trust center" })).toHaveAttribute("href", "/trust");
    await page.goto("/fr/trust");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", /\/fr\/trust$/);
  });

  test("axe: no serious or critical issues on /trust and /security (light and dark)", async ({ browser }, info) => {
    test.skip(isMobile(info), "one axe run is enough");
    for (const theme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({ reducedMotion: "reduce", baseURL: info.project.use.baseURL, viewport: { width: 1360, height: 860 } });
      await ctx.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch { /* blocked */ } }, theme);
      const page = await ctx.newPage();
      for (const path of ["/trust", "/security", "/ar/trust"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${theme} ${path} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`);
        expect(bad).toEqual([]);
      }
      await ctx.close();
    }
  });

  test("mobile: subprocessor rows stack with their labels", async ({ page }, info) => {
    test.skip(!isMobile(info), "phone layout only");
    await page.goto("/trust");
    const row = page.locator("#subprocessors tbody tr").first();
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const vw = page.viewportSize()!.width;
    expect(box!.width).toBeLessThanOrEqual(vw);
    await expect(page.locator("#subprocessors thead")).toHaveCSS("position", "absolute");
    await noOverflow(page);
  });
});

function evidencePath(name: string, project: string) {
  return new URL(`../../../evidence/ENT-E4.3/${name}-${project}.png`, import.meta.url).pathname;
}
