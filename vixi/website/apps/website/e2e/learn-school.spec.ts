// Vixi AI School: the school admin console (docs/EDUCATION.md §3.3, contract §2.6). The Lakeview High admin opens the
// console from Learn home, reads the overview, sets Vixi to Socratic and locks it for every class; a Lakeview teacher
// then sees the lock ("Set by your school") on the class policy chip and a disabled control in class settings. A new
// teacher with no org sets up a school and lands in its console. Screens go to evidence/L3-school (light + dark).
import { evidenceDir } from "./evidence";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, apiAs, expect, mockPost, newContext, signUp, test } from "./fixtures";

const EVIDENCE = evidenceDir("L3-school", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/L3-school"));

/** `scroll`: "top" puts the console's scroller at the top; a test id scrolls that element into view first. */
async function shots(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean; scroll?: string } = {}) {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.getByRole("status").first().waitFor({ state: "hidden", timeout: 8000 }).catch(() => undefined);
  if (opts.scroll === "top") await page.evaluate(() => document.querySelectorAll<HTMLElement>(".overflow-y-auto").forEach((el) => { el.scrollTop = 0; }));
  else if (opts.scroll) await page.getByTestId(opts.scroll).evaluate((el) => el.scrollIntoView({ block: "start" }));
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(EVIDENCE, `${name}-${info.project.name}-${theme}.png`), fullPage: opts.fullPage ?? false });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
async function signInAs(browser: Browser, info: TestInfo, email: string, password: string, next: string, watch: (p: Page) => void) {
  const context = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
  const page = await context.newPage();
  watch(page);
  await page.goto(`/signin?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => u.pathname === next.split("?")[0], { timeout: BOOT_TIMEOUT });
  return page;
}
const toast = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text }).first();

// Skipped: classes are enterprise-only (Arad, 2026-10-17). The console now lives at Settings → School
// (/app/settings/school) for admins of a sales-provisioned school; this flow is kept for that edition.
test.describe.skip("school admin console", () => {
  test.skip(!MOCK, "Lakeview High is the mock's seeded school");
  test.describe.configure({ timeout: 180_000 });

  test("admin: overview, policies (lock Socratic), students, guardians", async ({ browser, watch }, info) => {
    const page = await signInAs(browser, info, "admin@hermes.test", "admin-password", "/app/learn", watch);
    // Start from an unlocked school (the other project may have run first).
    expect((await apiAs(page, "PATCH", "/v1/edu/school/policy", { defaults: { tutorMode: "student_choice" }, locks: { tutorMode: false } })).status).toBe(200);
    await page.getByTestId("school-console-entry").click();
    await page.waitForURL(/\/app\/learn\/school/);
    await expect(page.getByTestId("school-name")).toHaveText("Lakeview High");
    await expect(page.getByTestId("count-classes")).toHaveText("3");
    await expect(page.getByTestId("count-teachers")).toHaveText("2");
    expect(Number(await page.getByTestId("count-students").textContent())).toBeGreaterThanOrEqual(10);
    expect(Number(await page.getByTestId("weekly-active").textContent())).toBeGreaterThan(0);
    await expect(page.getByTestId("daily-chart")).toBeVisible();
    await expect(page.getByTestId("tool-usage").getByRole("listitem").first()).toBeVisible();
    // The Work tab is for company orgs; school admins don't get it.
    await expect(page.getByRole("link", { name: "Work", exact: true })).toHaveCount(0);
    await noHorizontalScroll(page);
    await shots(page, "01-overview", info, { scroll: "top" });
    await shots(page, "01b-overview-charts", info, { scroll: "daily-chart" });

    // Policies: Socratic, locked for every class.
    await page.getByRole("tab", { name: "Policies" }).click();
    const policies = page.getByTestId("school-policies");
    await policies.getByRole("radiogroup", { name: "Default tutor mode" }).getByRole("radio", { name: "Socratic" }).click();
    await policies.getByTestId("lock-tutorMode").click();
    await expect(policies.getByTestId("lock-tutorMode")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("save-policy").click();
    await expect(toast(page, "School policy saved")).toBeVisible();
    await expect(page.getByTestId("audit-entry").first()).toContainText("Changed school policy");
    await expect(page.getByTestId("audit-entry").first()).toContainText("default tutor mode and tutor mode lock");
    await expect(page.getByTestId("save-policy")).toBeDisabled();
    await noHorizontalScroll(page);
    await shots(page, "02-policies", info, { scroll: "top" });
    await shots(page, "02b-policies-audit", info, { scroll: "school-audit" });

    // Classes now show the lock.
    await page.getByRole("tab", { name: "Classes" }).click();
    await expect(page.getByTestId("school-class-row").first().getByTestId("policy-chip-tutorMode")).toHaveAttribute("data-locked", "true");
    await expect(page.getByTestId("school-class-row").first()).toContainText("Tutor: Socratic");

    // Students: search, under-13 flags.
    await page.getByRole("tab", { name: "Students" }).click();
    await expect(page.getByTestId("school-person").first()).toBeVisible();
    await noHorizontalScroll(page);
    await shots(page, "03-students", info, { scroll: "top" });
    await page.getByTestId("search-students").fill("noah");
    await expect(page.getByTestId("school-person")).toHaveCount(1);
    await expect(page.getByTestId("school-person")).toContainText("Noah Kim");

    // Guardians: the seeded invite, and the weekly summary preview.
    await page.getByRole("tab", { name: "Guardians" }).click();
    await expect(page.getByTestId("guardian-row").first()).toContainText("Guardian of Noah Kim");
    await noHorizontalScroll(page);
    await shots(page, "04-guardians", info, { scroll: "top" });
    await page.getByTestId("preview-digest").first().click();
    await expect(page.getByTestId("digest-preview")).toContainText("Noah Kim’s week");
    await shots(page, "05-guardian-digest", info);
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: "LMS" }).click();
    await expect(page.getByLabel("Workspace domain")).toHaveValue("lakeview.edu");
    await shots(page, "06-lms", info, { scroll: "top" });
    await page.getByRole("tab", { name: "Data" }).click();
    await expect(page.getByTestId("school-export")).toBeVisible();
    await noHorizontalScroll(page);
    await shots(page, "07-data", info, { scroll: "top" });
    await page.context().close();
  });

  test("teacher: the class policy chip shows the school's lock", async ({ browser, watch }, info) => {
    const page = await signInAs(browser, info, "rivera@hermes.test", "teacher-password", "/app/learn/classes", watch);
    await page.getByTestId("class-card").filter({ hasText: "Biology 10" }).click();
    await page.waitForURL(/\/app\/learn\/classes\//);
    const chip = page.getByTestId("policy-chip-tutorMode");
    await expect(chip).toContainText("Tutor: Socratic");
    await expect(chip).toHaveAttribute("data-locked", "true");
    // Hover on desktop; a tap focuses it on a phone.
    if (info.project.name === "mobile") await chip.getByTestId("school-lock").click(); else await chip.getByTestId("school-lock").hover();
    await expect(chip.getByRole("tooltip")).toHaveText("Set by your school");
    await expect(chip.getByTestId("school-lock")).toHaveAttribute("title", "Set by your school");
    await noHorizontalScroll(page);
    await shots(page, "08-class-lock-chip", info);

    await page.getByRole("tab", { name: "Settings" }).click();
    const modes = page.getByRole("radiogroup", { name: "Tutor mode" });
    await expect(modes.getByRole("radio", { name: "Explain" })).toBeDisabled();
    await expect(page.getByTestId("policy-locked-note").first()).toContainText("Set by your school");
    // Not-locked fields stay editable.
    await expect(page.getByRole("switch", { name: "Allow final answers" })).toBeEnabled();
    await shots(page, "09-class-settings-locked", info);
    await page.context().close();
  });

  test("new teacher: set up your school, land in the console", async ({ page }, info) => {
    const { email } = await signUp(page, info, "school-setup");
    await mockPost("/__mock/edu/seed", { email, role: "teacher" });
    await page.goto("/app/learn");
    await page.getByTestId("setup-school").click();
    const dlg = page.getByRole("dialog", { name: "Set up your school" });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("School name").fill(`Hillside Middle ${info.project.name}`);
    await dlg.getByLabel(/School email domain/).fill("hillside.edu");
    await shots(page, "10-setup-school", info);
    await dlg.getByTestId("setup-school-submit").click();
    await page.waitForURL(/\/app\/learn\/school/);
    await expect(page.getByTestId("school-name")).toHaveText(`Hillside Middle ${info.project.name}`);
    await expect(page.getByTestId("count-classes")).toHaveText("0");
    await noHorizontalScroll(page);
    await shots(page, "11-new-school-console", info, { scroll: "top" });
  });
});
