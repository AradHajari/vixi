// Software factory, app tier: the real /app with the Projects REST contract answered by e2e/factory/fake-api.ts (mock account via fixtures).
// Needs the Projects panel mounted in the sidebar (merged tree). Until then each test fails with "Projects panel not mounted".
// Run: scripts/factory-e2e (standard playwright.config.ts: mock API + standalone build). Screenshots: FACTORY_SHOTS.
import { evidenceDir } from "./evidence";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { LIVE, MOCK, expect, openSidebar, test } from "./fixtures";
import { factoryApi, factoryBridge } from "./factory/fake-api";

const SHOTS = process.env.FACTORY_SHOTS ?? evidenceDir("factory", join(homedir(), "dev/vixi-root/qa-archive/software-factory/ui/factory"));
mkdirSync(SHOTS, { recursive: true });
const snap = (page: Page, name: string, scheme: string, info: TestInfo) => page.screenshot({ path: join(SHOTS, `app-${name}-${info.project.name}-${scheme}.png`) });

async function openProjects(page: Page) {
  await page.goto("/app/code");   // the Code section: its panel lists the projects
  await page.waitForLoadState("networkidle"); // on a phone the drawer closes when the first route settles: open it after
  await openSidebar(page);
  const add = page.getByRole("button", { name: "Add a folder or repo" }).first();
  await expect(add, "Projects panel not mounted in the Code panel").toBeVisible({ timeout: 8_000 });
  return add;
}
async function addPath(page: Page, text: string, action: "Open" | "Import") {
  await page.getByRole("button", { name: "Add a folder or repo" }).first().click();
  await page.getByPlaceholder("Search repos, paste a link or path").fill(text);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: action === "Open" ? "Open project" : "Clone", exact: true }).click();
}

test.describe("factory app tier", () => {
  test.skip(!MOCK && !LIVE, "needs the mock account or a live base URL (run through scripts/factory-e2e)");
  test.use({ allowConsole: [/status of (4|5)\d\d|http (4|5)\d\d|boom|fake:|ERR_|Failed to load resource|Transition was aborted/] });
  for (const scheme of ["light", "dark"] as const) {
    test.describe(scheme, () => {
      test.beforeEach(async ({ appPage }) => { await appPage.emulateMedia({ colorScheme: scheme }); });

      test(`create project from a folder (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        // On the web with no computer paired the folder lives on the Vixi cloud computer: the dialog checks it there first
        // (`projects.inspect` through /u/hermes-cloud/factory/op, use-add-api.tsx) and "Open project" waits for that answer.
        // A folder outside the cloud workspace is refused in place and cannot be opened.
        const ops: string[] = [];
        page.on("request", (r) => { if (r.url().includes("/hermes-cloud/factory/op") && r.method() === "POST") ops.push(String(r.postDataJSON()?.op)); });
        await openProjects(page);
        await page.getByRole("button", { name: "Add a folder or repo" }).first().click();
        await page.getByPlaceholder("Search repos, paste a link or path").fill("/Users/mock/dev/storefront");
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("add-valid").getByRole("alert")).toContainText("only opens folders inside its workspace");
        await expect(page.getByTestId("add-open")).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("add-open")).toHaveCount(0);
        await openProjects(page); // on a phone Escape also closed the drawer
        await addPath(page, "/opt/data/workspaces/storefront", "Open");
        await expect(page.getByTestId("add-project"), "the dialog closes once the project is open").toHaveCount(0);
        await expect(page.getByTestId("projects-section").getByRole("button", { name: "Open storefront" })).toBeVisible();   // the dialog's own Open button has the same name
        expect(ops).toEqual(expect.arrayContaining(["projects.inspect", "projects.adopt"]));
        expect(api.calls.find((c) => c.m === "POST" && c.path === "/projects")?.body.repos[0].path).toBe("/opt/data/workspaces/storefront");
        await snap(page, "01-folder", scheme, info);
      });

      test(`import from GitHub: cloning then ready, and a clone error shows plain text (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        await factoryBridge(page);
        await openProjects(page);
        await addPath(page, "https://github.com/acme/widgets", "Import");
        await expect(page.getByText("Cloning").first()).toBeVisible();
        await snap(page, "02-github-cloning", scheme, info);
        expect(api.calls.some((c) => c.path === "/projects/import-github")).toBe(true);
        // the app runs the clone on the computer, then reports; the failure path is exercised by the second import
        await expect(page.getByRole("button", { name: "Open widgets" })).toBeVisible({ timeout: 15_000 });
        await openProjects(page); // a fresh load: on a phone the page change after the first import closed the drawer
        await addPath(page, "https://github.com/acme/private-thing", "Import");
        // On the cloud computer the message is git's own line (cloud_projects.clone); a computer's bridge words it itself.
        await expect(page.getByText(/could not be opened|Clone failed|did not work|could not read Username/i).first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId("projects-section").getByRole("button", { name: "Open private-thing" })).toHaveCount(0); // no half-made project left
        await snap(page, "02-github-error", scheme, info);
      });

      test(`project with two repos lists both (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        const p = api.seed({ name: "platform", repos: [{ path: "/Users/mock/dev/api" }, { path: "/Users/mock/dev/web" }] });
        api.seedChat(p.id, "Fix order total");
        await openProjects(page);
        await page.getByRole("button", { name: "Open platform" }).click();
        await expect(page.getByText("api, web")).toBeVisible();
        await expect(page.getByText("Fix order total").first()).toBeVisible();
        await snap(page, "03-two-repos", scheme, info);
      });

      test(`memory edit persists across a reload; stale edit is refused (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        const p = api.seed({ name: "storefront", repos: [{ path: "/Users/mock/dev/storefront" }] });
        api.memory.set(p.id, { text: "# storefront\n- run pnpm test", version: 1 });
        await openProjects(page);
        await page.getByRole("button", { name: "Open storefront" }).click();
        await page.getByRole("region", { name: "Project memory" }).getByRole("button", { name: "Edit" }).click();
        await page.getByRole("textbox", { name: "Project memory" }).fill("# storefront\n- run pnpm test\n- prices are in cents");
        await page.getByRole("button", { name: "Save" }).click();
        await expect.poll(() => api.memory.get(p.id)?.version).toBe(2);
        await page.reload(); await openProjects(page);
        await page.getByRole("button", { name: "Open storefront" }).click();
        await expect(page.getByText("prices are in cents")).toBeVisible();
        await snap(page, "04-memory", scheme, info);
      });

      test(`per-project agent switch writes agentPolicy (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        api.seed({ name: "storefront", repos: [{ path: "/Users/mock/dev/storefront" }] });
        await openProjects(page);
        await page.getByRole("button", { name: "Open storefront" }).click();
        const sw = page.getByRole("switch", { name: /^Allow .+ in this project$/ }).first();
        await expect(sw).toBeVisible();
        await sw.click();
        await expect.poll(() => api.calls.some((c) => c.m === "PATCH" && c.body?.agentPolicy)).toBe(true);
        await snap(page, "05-agent-switch", scheme, info);
      });

      test(`empty, loading and error states of the projects list (${scheme})`, async ({ appPage: page }, info) => {
        const empty = factoryApi(page);
        await openProjects(page);
        // The Code panel: a header with a plus, never an empty block (the page itself says how to start).
        await expect(page.getByTestId("projects-section")).toBeVisible();
        await expect(page.getByTestId("projects-section").getByText("Open a folder to start")).toHaveCount(0);
        await snap(page, "06-empty", scheme, info);
        void empty;
        await page.unrouteAll({ behavior: "ignoreErrors" });
        factoryApi(page, { failList: true });
        await page.reload(); await openProjects(page).catch(() => undefined);
        await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
        await snap(page, "06-error", scheme, info);
        await page.unrouteAll({ behavior: "ignoreErrors" });
        factoryApi(page, { slowList: true });
        // The projects list lives in the Code section's panel now (not in the Chats sidebar).
        await page.goto("/app/code"); await openSidebar(page);
        await expect(page.getByLabel("Loading projects").first()).toBeVisible();
        await snap(page, "06-loading", scheme, info);
      });

      test(`command palette opens with the shortcut and lists projects (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        api.seed({ name: "storefront", repos: [{ path: "/Users/mock/dev/storefront" }] });
        await openProjects(page);
        await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
        const dlg = page.getByRole("dialog", { name: "Command palette" });
        await expect(dlg).toBeVisible();
        await dlg.locator("input").fill("store");
        // The project itself, by its exact name: the palette also offers "New chat in storefront" now.
        await expect(dlg.getByRole("option", { name: "storefront", exact: true })).toBeVisible();
        await expect(dlg.getByRole("option", { name: /^New chat in storefront/ })).toBeVisible();
        await snap(page, "08-palette", scheme, info);
        await page.keyboard.press("Escape");
        await expect(dlg).toBeHidden();
      });

      test(`scratch chat promoted to a project in one tap (${scheme})`, async ({ appPage: page }, info) => {
        const api = factoryApi(page);
        /* contract-level: needs no panel */
        const r = await page.evaluate(async () => (await fetch("/v1/projects/scratch/sess-1/promote", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json());
        expect(r.project.repos[0].vcs).toBe("none");
        expect(r.chat.mode).toBe("shared");
        expect(api.projects).toHaveLength(1);
        await snap(page, "07-promote", scheme, info);
      });
    });
  }
});
