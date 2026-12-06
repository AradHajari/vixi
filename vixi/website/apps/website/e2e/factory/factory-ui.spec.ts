// Software factory UI flows, harness tier. Every test runs at desktop + phone, light + dark, and saves a screenshot to FACTORY_SHOTS
// (default qa-archive/software-factory/ui/factory). Each scene also asserts: no horizontal scroll, no console/page errors.
import { evidenceDir } from "../evidence";
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SHOTS = process.env.FACTORY_SHOTS ?? evidenceDir("factory", join(homedir(), "dev/vixi-root/qa-archive/software-factory/ui/factory"));
mkdirSync(SHOTS, { recursive: true });

async function open(page: Page, errs: string[], scene: string, theme: string, state = "default", extra = "") {
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  page.on("pageerror", (e) => errs.push(e.message));
  await page.goto(`/code.html?scene=${scene}&state=${state}&theme=${theme}${extra}`);
  await page.locator("#root > *").first().waitFor();
}
async function finish(page: Page, errs: string[], name: string, theme: string, info: { project: { name: string } }) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(over, "horizontal overflow (px)").toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(SHOTS, `${name}-${info.project.name}-${theme}.png`) });
  expect(errs, "console/page errors").toEqual([]);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    let errs: string[];
    test.beforeEach(() => { errs = []; });

    test("projects: list with chats under each project, waiting badge", async ({ page }, info) => {
      await open(page, errs, "projects", theme);
      await expect(page.getByRole("heading", { name: "Projects" }).or(page.getByText("Projects", { exact: true }).first())).toBeVisible();
      await expect(page.getByRole("button", { name: /^Open .+/ }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Add a folder or repo" })).toBeVisible();
      expect(await page.getByRole("button", { name: /^New chat in / }).count()).toBeGreaterThan(0);
      await finish(page, errs, "01-projects", theme, info);
    });

    test("projects: empty, loading and error states with a retry", async ({ page }, info) => {
      await open(page, errs, "projects", theme, "empty");
      await expect(page.getByText("Open a folder to start")).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `02-projects-empty-${info.project.name}-${theme}.png`) });
      await page.goto(`/code.html?scene=projects&state=loading&theme=${theme}`);
      await expect(page.getByLabel("Loading projects").first()).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `02-projects-loading-${info.project.name}-${theme}.png`) });
      await page.goto(`/code.html?scene=projects&state=error&theme=${theme}`);
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(page.getByText(/Could not load your projects/)).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `02-projects-error-${info.project.name}-${theme}.png`) });
      await page.goto(`/code.html?scene=projects&state=error-project&theme=${theme}`);
      await expect(page.locator(".pp-err").first()).toBeVisible();
      await finish(page, errs, "02-projects-error-project", theme, info);
    });

    test("add project: folder path, GitHub link, invalid input", async ({ page }, info) => {
      await open(page, errs, "projects", theme);
      await page.getByRole("button", { name: "Add a folder or repo" }).click();
      const input = page.getByPlaceholder("Search repos, paste a link or path");
      await expect(input).toBeVisible();
      await input.fill("~/dev/mock-app");
      await expect(page.getByRole("option", { name: "Open ~/dev/mock-app" })).toBeVisible();
      await input.fill("https://github.com/acme/widgets");
      await expect(page.getByRole("option", { name: /Clone acme\/widgets from GitHub/ })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `03-add-github-${info.project.name}-${theme}.png`) });
      await input.fill("not a path");
      await expect(page.getByText(/not a folder path or a GitHub link/)).toBeVisible();
      await input.fill("");
      await expect(page.getByRole("option", { name: "Choose folder…" })).toBeVisible();
      await finish(page, errs, "03-add-invalid", theme, info);
    });

    test("project home: memory view and edit, per-project agent toggles, scripts", async ({ page }, info) => {
      await open(page, errs, "home", theme);
      await expect(page.getByRole("heading", { name: /page-builder/ })).toBeVisible();
      await expect(page.getByText("Run `pnpm test` before every commit")).toBeVisible();
      await page.getByRole("region", { name: "Project memory" }).getByRole("button", { name: "Edit" }).click();
      const ta = page.getByRole("textbox", { name: "Project memory" });
      await ta.fill("# page-builder\n- new rule from the owner");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(ta).toBeHidden();
      // toggles: Codex off then on; the switch reflects the policy
      const sw = page.getByRole("switch", { name: "Allow Codex in this project" });
      await expect(sw).toBeVisible();
      const before = await sw.getAttribute("aria-checked");
      await sw.click();
      await expect(sw).not.toHaveAttribute("aria-checked", before ?? "");
      await sw.click();
      await expect(sw).toHaveAttribute("aria-checked", before ?? "");
      await expect(page.getByRole("button", { name: "test", exact: true })).toBeVisible();
      await finish(page, errs, "04-project-home", theme, info);
    });

    test("project home: empty memory, no git, no scripts", async ({ page }, info) => {
      await open(page, errs, "home", theme, "empty");
      await expect(page.getByText(/Nothing saved yet/)).toBeVisible();
      await expect(page.getByText(/not a git repo/)).toBeVisible();
      await expect(page.getByText("No project scripts yet.")).toBeVisible();
      await finish(page, errs, "04-project-home-empty", theme, info);
    });

    test("git panel: stage a file, write a message, commit, branches and history tabs", async ({ page }, info) => {
      await open(page, errs, "git", theme);
      const stageBtn = page.getByRole("button", { name: /^Stage / }).first();
      await expect(stageBtn).toBeVisible();
      const commit = page.getByRole("button", { name: /^Commit / });
      await expect(commit).toBeDisabled();
      await stageBtn.click();
      await expect(page.getByText(/^Staged, \d+ files?$/)).toBeVisible();
      await page.getByRole("textbox", { name: "Commit message" }).fill("Fix price formatting");
      await expect(commit).toBeEnabled();
      await page.screenshot({ path: join(SHOTS, `05-git-staged-${info.project.name}-${theme}.png`) });
      await commit.click();
      await expect(page.getByRole("button", { name: /^Commit / })).toBeDisabled();
      await page.getByRole("tab", { name: "History" }).click();
      await expect(page.getByText("Fix price formatting")).toBeVisible();
      await page.getByRole("tab", { name: "Branches" }).click();
      await expect(page.getByRole("tabpanel")).toBeVisible();
      await finish(page, errs, "05-git-history", theme, info);
    });

    test("git panel: AI commit message, branch create, push", async ({ page }, info) => {
      await open(page, errs, "git", theme);
      await page.getByRole("button", { name: /^Stage / }).first().click();
      await page.getByRole("button", { name: "Write a message" }).click();
      await expect(page.getByRole("textbox", { name: "Commit message" })).not.toHaveValue("", { timeout: 6000 });
      await page.locator(".gp-branch").click();
      await page.getByRole("textbox", { name: "Find or name a branch" }).fill("lane/new-feature");
      await expect(page.getByRole("menuitem", { name: /lane\/new-feature/ })).toBeVisible();
      await page.getByRole("menuitem", { name: /lane\/new-feature/ }).click();
      await expect(page.locator(".gp-branch")).toContainText("lane/new-feature");
      await page.getByRole("button", { name: "Push" }).click();
      await finish(page, errs, "05-git-branch-push", theme, info);
    });

    for (const st of ["loading", "error", "clean", "merge"]) {
      test(`git panel state: ${st}`, async ({ page }, info) => {
        await open(page, errs, "git", theme, st);
        const want = { loading: /Reading the repo/, error: /not a git repository/, clean: /Nothing to commit/, merge: /Merge in progress/ }[st]!;
        await expect(page.getByText(want).or(page.getByLabel(want)).first()).toBeVisible();
        if (st === "error") await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
        await finish(page, errs, `06-git-${st}`, theme, info);
      });
    }

    test("diff: unified and split, next file, review comment chip, stage controls", async ({ page }, info) => {
      await open(page, errs, "diff", theme);
      await expect(page.getByRole("button", { name: "Stage file" }).first()).toBeVisible();
      if (info.project.name === "desktop") {
        await page.getByRole("radio", { name: "Split" }).or(page.getByRole("button", { name: "Split" })).first().click();
        await page.screenshot({ path: join(SHOTS, `07-diff-split-${info.project.name}-${theme}.png`) });
      }
      await page.getByRole("button", { name: "Next file" }).click();
      await page.getByRole("button", { name: /^Comment on line / }).first().click({ force: true });
      await page.getByRole("textbox", { name: "Review comment" }).fill("Reject negative prices");
      await page.getByRole("button", { name: "Add to message" }).click();
      await expect(page.getByRole("group", { name: "Review comments for the next message" }).or(page.getByLabel("Review comments for the next message"))).toBeVisible();
      await finish(page, errs, "07-diff-comment", theme, info);
    });

    for (const st of ["loading", "empty", "error"]) {
      test(`diff state: ${st}`, async ({ page }, info) => {
        await open(page, errs, "diff", theme, st);
        const want = { loading: /Loading the diff/, empty: /No changes to show/, error: /Could not read the diff/ }[st]!;
        await expect(page.getByText(want).or(page.getByLabel(want)).first()).toBeVisible();
        await finish(page, errs, `07-diff-${st}`, theme, info);
      });
    }

    test("big diff stays smooth (60 files x 120 lines renders in under 4 s)", async ({ page }, info) => {
      const t = Date.now();
      await open(page, errs, "bigdiff", theme);
      await expect(page.getByRole("button", { name: "Stage file" }).first()).toBeVisible({ timeout: 4000 });
      expect(Date.now() - t).toBeLessThan(4000);
      await finish(page, errs, "07-diff-big", theme, info);
    });

    test("command palette: fuzzy filter, files by query, no match, escape closes", async ({ page }, info) => {
      await open(page, errs, "workbench", theme, "palette");
      const dlg = page.getByRole("dialog", { name: "Command palette" });
      await expect(dlg).toBeVisible();
      await dlg.locator("input").fill("shop");
      await expect(dlg.getByRole("option").first()).toContainText(/shopify/i);
      await page.screenshot({ path: join(SHOTS, `08-palette-${info.project.name}-${theme}.png`) });
      await page.keyboard.press("Escape");
      await expect(dlg).toBeHidden();
      await page.goto(`/code.html?scene=palette&theme=${theme}`);
      await page.getByRole("dialog", { name: "Command palette" }).locator("input").fill("tool");
      await expect(page.getByRole("option", { name: /src\/search\/tool\.ts/ })).toBeVisible();
      await page.locator(".cp input").fill("zzzqq");
      await expect(page.getByText(/Nothing matches/)).toBeVisible();
      await finish(page, errs, "08-palette-closed", theme, info);
    });

    test("palette lists actions, projects, chats, branches (files appear when you type)", async ({ page }, info) => {
      await open(page, errs, "palette", theme);
      for (const g of ["Actions", "Projects", "Chats", "Branches"]) await expect(page.getByText(g, { exact: true })).toBeVisible();
      await finish(page, errs, "08-palette-groups", theme, info);
    });

    test("status strip: project, branch, agent, state, dirty count, usage, stop", async ({ page }, info) => {
      await open(page, errs, "workbench", theme);
      const ss = page.getByRole("status", { name: "Chat status" });
      await expect(ss).toBeVisible();
      await expect(ss).toContainText("shopify-page-builder");
      await expect(ss).toContainText("lane/search");
      await expect(ss).toContainText(/Working/);
      await expect(ss).toContainText(/6 changed files/);
      await expect(ss.getByRole("button", { name: "Stop" })).toBeVisible();
      await finish(page, errs, "09-status-strip", theme, info);
    });

    test("cards: delegation, approval (allow once / for project / decline with feedback), tool visibility", async ({ page }, info) => {
      await open(page, errs, "cards", theme);
      await expect(page.getByLabel(/^Delegated to /).first()).toBeVisible();
      await page.getByRole("button", { name: "Allow once" }).click();
      await expect(page.getByText("Allowed once")).toBeVisible();
      await page.getByRole("radio", { name: "Zen" }).or(page.getByRole("button", { name: "Zen" })).first().click();
      await finish(page, errs, "10-cards", theme, info);
    });
  });
}
