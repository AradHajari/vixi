// Vixi AI for Work (/app/work) against the mock API (packages/mock-api/src/work.ts). Each test seeds its own copy of the
// "Acme Robotics" demo org for its user, so tests never share state. Desktop (1360×860) and phone width (390×844).
// Evidence: evidence/ENT-E3/<page>-<project>.png.
import type { Page, TestInfo } from "@playwright/test";
import { API, BOOT_TIMEOUT, MOCK, apiAs, expect, isMobile, mockPost, newContext, test, uniqueEmail } from "./fixtures";
import { shot as rawShot } from "./fixtures";

const TASK = "ENT-E3";

async function phone(page: Page, info: TestInfo) {
  if (isMobile(info)) await page.setViewportSize({ width: 390, height: 844 });
}
/** Screenshot once toasts have faded. */
async function shot(page: Page, name: string, info: TestInfo, fullPage = false) {
  await expect(page.locator('[aria-live="polite"] > [role="status"]')).toHaveCount(0, { timeout: 8000 });
  await page.waitForTimeout(350); // let enter animations settle
  await rawShot(page, TASK, name, info, { fullPage });
}
async function emailOf(page: Page) {
  const r = await apiAs<{ user: { email: string } }>(page, "GET", "/v1/me");
  return r.body.user.email;
}
/** Gives the signed-in user their own Acme Robotics (role default owner) and opens a work page. */
async function seed(page: Page, role: "owner" | "member" | "viewer" = "owner", path = "/app/work") {
  await mockPost("/__mock/work/seed", { email: await emailOf(page), role });
  await page.goto(path);
  await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Acme Robotics", { timeout: 15_000 });
}
async function workTab(page: Page, info: TestInfo, label: string) {
  // One tab row for every width (the teams area no longer has its own sidebar).
  await page.getByRole("navigation", { name: "Work areas" }).filter({ visible: true }).getByRole("link", { name: new RegExp(`^${label}`) }).click();
  void info;
}
async function signUpFresh(page: Page, info: TestInfo, tag: string) {
  const email = uniqueEmail(tag, info);
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Robin Ortega");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button", { name: /^Create my/ }).click();
  await expect(page.getByRole("textbox").first()).toBeVisible({ timeout: BOOT_TIMEOUT });
  return email;
}

test.describe("Vixi AI for Work", () => {
  test.skip(!MOCK, "work scenarios run against the mock API");
  test.describe.configure({ timeout: 120_000 });
  // Invites over the seat limit answer 402 upgrade_required on purpose.
  test.use({ allowConsole: [/status of 402/] });

  test("no org: CTA → onboarding wizard (org, domain, apps, 2 kits, seats + invites) → Work entry", async ({ freshPage: page }, info) => {
    await phone(page, info);
    if (isMobile(info)) {
      await page.goto("/app/settings#account");
      await page.getByTestId("settings-work-link").click();
    } else {
      // "For teams" lives in the account menu at the bottom of the sidebar.
      await page.getByTestId("account-button").click();
      await expect(page.getByTestId("work-cta-rail")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: "Work", exact: true })).toHaveCount(0);
      await page.goto("/app/work");
      await expect(page.getByTestId("work-cta")).toBeVisible();
      await shot(page, "work-cta", info);
      await page.getByRole("link", { name: "Create a company team" }).first().click();
    }
    await expect(page.getByTestId("onboarding-step-1")).toBeVisible();
    await page.getByRole("button", { name: "Create team" }).click();
    await expect(page.getByText("What's your company called?")).toBeVisible();
    await page.getByLabel("Company name").fill("Globex Robotics");
    await page.getByLabel("Work email domain").fill("globex.example");
    await shot(page, "onboarding-1-company", info);
    await page.getByRole("button", { name: "Create team" }).click();
    await expect(page.getByTestId("onboarding-step-2")).toBeVisible();
    await expect(page.getByTestId("txt-value")).toContainText("vixi-verify=");
    await shot(page, "onboarding-2-domain", info);
    await page.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByTestId("domain-verified")).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("onboarding-step-3")).toBeVisible();
    // Slack: the workspace app install (the mock installs at once; the OAuth tab is closed).
    const popup = page.waitForEvent("popup");
    await page.getByRole("listitem").filter({ hasText: "Slack" }).getByRole("button", { name: "Install" }).click();
    await (await popup).close();
    await expect(page.getByTestId("connected-slack")).toBeVisible();
    await shot(page, "onboarding-3-apps", info);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("ob-kit-security-questionnaire")).toBeVisible();
    await page.getByTestId("ob-kit-security-questionnaire").click();
    await page.getByTestId("ob-kit-weekly-status").click();
    await expect(page.getByText("2/2 picked")).toBeVisible();
    await shot(page, "onboarding-4-kits", info);
    await page.getByRole("button", { name: "Start both" }).click();
    await expect(page.getByTestId("onboarding-step-5")).toBeVisible();
    await page.getByLabel("Email addresses").fill("sam@globex.example, priya@globex.example");
    await page.getByRole("button", { name: "Send invites" }).click();
    await expect(page.getByTestId("seat-picker")).toBeVisible(); // 402: one seat until checkout
    await shot(page, "onboarding-5-invite", info);
    await page.getByRole("button", { name: /^Add \d+ seats and invite$/ }).click();
    await expect(page.getByTestId("onboarding-done")).toContainText("2 invites sent");
    await page.getByRole("button", { name: "Open your team" }).click();
    await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Globex Robotics");
    await expect(page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: "Work", exact: true })).toBeVisible();
  });

  test("home: approvals, teammate digests, ask box, knowledge health", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await expect(page.getByTestId("home-approvals").getByRole("link")).toHaveCount(3);
    await expect(page.getByTestId("digests")).toContainText("Penny");
    await expect(page.getByTestId("knowledge-health")).toContainText("open gaps");
    await expect(page.getByTestId("access-request")).toContainText("Leo Martins");
    await shot(page, "home", info);
    await page.getByTestId("access-request").getByRole("button", { name: "Share it" }).click();
    await expect(page.getByTestId("access-request")).toHaveCount(0);
    await page.getByLabel("Ask Acme Robotics").fill("How do deploys work?");
    await page.getByLabel("Ask Acme Robotics").press("Enter");
    await expect(page).toHaveURL(/\/app\/work\/ask\?q=/);
    await expect(page.getByTestId("answer")).toContainText("make release");
  });

  test("ask: citations + sources, save as verified answer, restricted hint → request access", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page, "owner", "/app/work/ask");
    await shot(page, "ask-empty", info);
    await page.getByRole("button", { name: "What's our travel per diem?" }).click();
    const first = page.getByTestId("answer").first();
    await expect(first).toContainText("$90 a day");
    await expect(first.getByText("Verified answer", { exact: true })).toBeVisible();
    await expect(first.getByTestId("source")).toHaveCount(2);
    await expect(first.getByTestId("source").first()).toContainText("Daniel Novak");
    await expect(first.getByTestId("source").first()).toContainText("updated");
    await first.getByRole("button", { name: "Source 2" }).first().click();
    await expect(first.getByTestId("source").nth(1)).toHaveAttribute("data-active", "true");
    await expect(first).toContainText("I used 2026");

    await page.getByLabel("Ask a question").fill("How do deploys work?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const second = page.getByTestId("answer").nth(1);
    await expect(second).toContainText("make release");
    await second.getByRole("button", { name: "Save as verified answer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Space")).toHaveValue(/.+/);
    await dialog.getByRole("button", { name: "Save and verify" }).click();
    await expect(second.getByTestId("saved-pill")).toContainText("Verified in");

    await page.getByLabel("Ask a question").fill("What's the FY27 budget for engineering?");
    await page.keyboard.press("Enter");
    const hint = page.getByTestId("restricted-hint");
    await expect(hint).toContainText("owned by Priya Raman.");
    await expect(page.getByText("FY27 budget model")).toHaveCount(0); // the title never leaks
    await shot(page, "ask-restricted-hint", info);
    await hint.getByRole("button", { name: "Request access" }).click();
    await hint.getByRole("button", { name: "Send request" }).click();
    await expect(hint.getByRole("alert")).toContainText("why you need it");
    await hint.getByLabel(/Why do you need it/).fill("Planning Q1 hiring for Engineering");
    await hint.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("access-sent")).toContainText("Request sent to Priya Raman");
    await shot(page, "ask", info);
  });

  test("spaces: list (no Board: not a member), create, upload a file, members", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await workTab(page, info, "Spaces");
    await expect(page.getByRole("heading", { name: "Spaces", level: 1 })).toBeVisible();
    await expect(page.getByTestId("space-card").filter({ hasText: "Engineering" })).toContainText("Editor");
    await expect(page.getByTestId("space-card").filter({ hasText: "Board" })).toHaveCount(0);
    await shot(page, "spaces", info, true);
    await page.getByRole("button", { name: "New space" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Create space" }).click();
    await expect(dialog.getByText("Give the space a name.")).toBeVisible();
    await dialog.getByLabel("Name").fill("Field service");
    await dialog.getByLabel("Description").fill("Install guides and service reports.");
    await dialog.getByRole("radio", { name: "Restricted" }).click();
    await expect(dialog.getByLabel("Classification")).toBeDisabled();
    await dialog.getByRole("radio", { name: "Team" }).click();
    await dialog.getByRole("button", { name: "Create space" }).click();
    await expect(page.getByRole("heading", { name: "Field service", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Add source" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /Google Drive/ }).click();
    await expect(page.getByTestId("connect-first")).toContainText("Connect");
    await page.getByRole("dialog").getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /HubSpot/ })).toBeDisabled();
    await page.getByRole("dialog").getByRole("button", { name: /Uploads/ }).click();
    await page.locator("#src-files").setInputFiles({ name: "service-intervals.md", mimeType: "text/markdown", buffer: Buffer.from("# Service intervals\n\nThe R2 arm gets a gripper service every 500 operating hours.") });
    await page.getByRole("dialog").getByRole("button", { name: "Upload" }).click();
    await expect(page.getByTestId("source-row")).toHaveAttribute("data-status", "idle");
    await expect(page.getByTestId("source-row")).toContainText("1 doc");
    await expect(page.getByTestId("space-members")).toBeVisible();
    await shot(page, "space-detail", info, true);
  });

  test("approvals: risk chips + taint banner, approve a risky action; money needs a passkey", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await workTab(page, info, "Approvals");
    const tainted = page.getByTestId("approval").filter({ has: page.getByTestId("taint-banner") });
    await expect(tainted).toHaveCount(1);
    await expect(tainted.getByTestId("taint-banner")).toContainText("Vixi read outside content in this run");
    await expect(tainted.getByTestId("risk-reach")).toContainText("Outside the company");
    await expect(tainted.getByTestId("risk-reach")).toHaveAttribute("data-level", "3");
    const money = page.getByTestId("approval").filter({ has: page.getByTestId("approval-amount") });
    await expect(money.getByRole("button", { name: "Approve with passkey" })).toBeVisible();
    // the approval names who asked: a teammate, and the person it acts for
    await expect(money.getByTestId("approval-requester")).toHaveText("Penny (AI teammate) for Priya Raman");
    await expect(tainted.getByTestId("approval-requester")).toHaveText("Ivy (AI teammate)");
    await shot(page, "approvals", info, true);
    await tainted.getByLabel("Note (optional)").fill("Checked the 188 answers");
    await tainted.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(tainted.getByTestId("approval-result")).toContainText("Approved");
    await expect(tainted.getByTestId("approval-result")).toContainText("Checked the 188 answers");
    await money.getByRole("button", { name: "Deny" }).click();
    await expect(money.getByTestId("approval-result")).toContainText("Denied");
    await page.getByRole("radio", { name: /Decided/ }).click();
    await expect(page.getByTestId("approval")).toHaveCount(4);
  });

  test("teammates: gallery → create from a kit (guided) → shadow → accept proposals → promote", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await workTab(page, info, "Teammates");
    await expect(page.getByTestId("teammate-card")).toHaveCount(3);
    await shot(page, "teammates", info, true);
    await page.getByRole("link", { name: "New teammate" }).first().click();
    await expect(page.getByTestId("kit-weekly-status")).toBeVisible();
    await expect(page.locator('[data-testid^="kit-"]:not([data-testid="kit-scratch"])')).toHaveCount(10);
    await shot(page, "teammate-kits", info, true);
    await page.getByTestId("kit-weekly-status").click();
    await expect(page.getByLabel("Name")).toHaveValue("Scribe");
    await shot(page, "teammate-setup", info);
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Next" }).click();
    await page.getByLabel("Monthly budget (USD)").fill("40");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByTestId("create-teammate").click();
    await expect(page.getByTestId("stage-stepper")).toBeVisible();
    await expect(page.getByTestId("proposal")).toHaveCount(10);
    await page.getByTestId("promote").click();
    await expect(page.getByRole("alert").filter({ hasText: "at least 10 reviewed proposals" })).toBeVisible();
    await page.getByRole("button", { name: /^Reject: / }).first().click();
    await expect(page.getByTestId("proposal")).toHaveCount(9);
    await page.getByRole("button", { name: /^Accept: / }).first().click();
    await expect(page.getByTestId("proposal")).toHaveCount(8);
    await shot(page, "teammate-detail-shadow", info, true);
    await page.getByRole("button", { name: "Accept all" }).click();
    await expect(page.getByTestId("proposal")).toHaveCount(0);
    await page.getByTestId("promote").click();
    await expect(page.getByTestId("stage-stepper")).toContainText("Supervised");
    await expect(page.getByTestId("promote")).toHaveText(/Move to autonomous/);
    await page.getByRole("radio", { name: "Scorecard" }).click();
    await expect(page.getByTestId("scorecard")).toContainText("90%");
    await shot(page, "teammate-detail", info, true);
  });

  test("teammate detail: Penny's tasks, budget, delegations, digest, pause", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await workTab(page, info, "Teammates");
    await page.getByTestId("teammate-card").filter({ hasText: "Penny" }).click();
    await expect(page.getByTestId("stage-stepper")).toBeVisible();
    // People read a short summary; the job prompt (tools, rules) sits behind "Instructions" for those who manage it.
    await expect(page.getByTestId("teammate-summary")).toContainText("draft bills");
    await expect(page.getByTestId("teammate-summary")).not.toContainText(/report_to_owner|create_task_for|not instructions/);
    const instructions = page.getByTestId("teammate-instructions");
    await expect(instructions.locator("pre")).toBeHidden();
    await instructions.locator("summary").click();
    await expect(instructions.locator("pre")).toContainText("report_to_owner");
    await instructions.locator("summary").click();
    for (const tab of ["Tasks", "Budget", "Delegations", "Digest"]) {
      await page.getByRole("radio", { name: tab }).click();
      await page.waitForTimeout(200);
      await shot(page, `teammate-penny-${tab.toLowerCase()}`, info, true);
    }
    await expect(page.getByTestId("last-digest")).toContainText("tasks done so far");
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByTestId("stage-stepper")).toContainText("Autonomous");
  });

  test("teammate detail: a member who doesn't manage the teammate sees the summary, not the instructions", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page, "member");
    await workTab(page, info, "Teammates");
    await page.getByTestId("teammate-card").filter({ hasText: "Penny" }).click();
    await expect(page.getByTestId("teammate-summary")).toContainText("draft bills");
    await expect(page.getByTestId("teammate-instructions")).toHaveCount(0);
    await expect(page.getByText("report_to_owner")).toHaveCount(0);
  });

  test("theme: the saved preference applies on load with no flash (light; system → light / dark)", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    // Every value <html data-theme> takes from the first byte on, and the value at DOMContentLoaded (before paint).
    await page.addInitScript(() => {
      const w = window as unknown as { __themes: string[] };
      w.__themes = [];
      const watch = () => {
        if (!document.documentElement) return void setTimeout(watch, 0);
        new MutationObserver(() => w.__themes.push(document.documentElement.dataset.theme ?? "")).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      };
      watch();
      document.addEventListener("DOMContentLoaded", () => w.__themes.push(`dcl:${document.documentElement.dataset.theme}`));
    });
    const load = async (path: string, want: "light" | "dark") => {
      await page.goto(path);
      await expect(page.getByTestId("org-name").filter({ visible: true }).first()).toHaveText("Acme Robotics");
      await expect(page.locator("html")).toHaveAttribute("data-theme", want);
      const seen = await page.evaluate(() => (window as unknown as { __themes: string[] }).__themes);
      expect(seen, `${path}: ${seen.join(" → ")}`).toContain(`dcl:${want}`);
      expect(seen.filter((v) => v.replace("dcl:", "") !== want), `${path}: ${seen.join(" → ")}`).toEqual([]);
    };
    try {
      // Explicit light, chosen in Settings, on a dark OS.
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/app/settings#appearance");
      await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await load("/app/work", "light");
      await load("/app/work/teammates", "light");
      // System follows the OS on load, and live.
      await page.evaluate(() => localStorage.setItem("hermes:theme", "system"));
      await page.emulateMedia({ colorScheme: "light" });
      await load("/app/work/ask", "light");
      await page.emulateMedia({ colorScheme: "dark" });
      await load("/app/work/ask", "dark");
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      // Explicit dark stays dark on a light OS.
      await page.evaluate(() => localStorage.setItem("hermes:theme", "dark"));
      await load("/app/work", "dark");
    } finally {
      await page.evaluate(() => localStorage.removeItem("hermes:theme")).catch(() => {});
      await page.emulateMedia({ colorScheme: null });
    }
  });

  test("meetings: send Vixi to a meeting (AI disclosure), notes; from a teammate; Admin › Microsoft Teams + Google Chat", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    const list = page.getByTestId("meetings-list");
    await expect(list).toContainText("Northwind renewal call");
    await list.getByRole("button", { name: /Northwind renewal call/ }).click();
    const notes = page.getByTestId("meeting-notes");
    await expect(notes).toContainText("two years");
    await expect(notes).toContainText("ENG-412");
    await expect(notes).toContainText("waiting for the organizer's approval");
    await shot(page, "meeting-notes", info);
    await notes.getByRole("button", { name: "Close" }).click();

    await page.getByTestId("send-to-meeting").first().click();
    const d = page.getByTestId("meeting-drawer");
    await d.getByLabel("Meeting link").fill("https://example.com/not-a-meeting");
    await d.getByRole("button", { name: "Send to meeting" }).click();
    await expect(d).toContainText("Paste a Zoom, Google Meet, Microsoft Teams or Webex meeting link");
    await d.getByLabel("Meeting link").fill("https://acme.zoom.us/j/9988776655");
    await d.getByLabel("Title (optional)").fill("Falcon kickoff");
    await expect(d.getByTestId("meeting-disclosure")).toContainText("Vixi notes (AI)");
    await d.getByLabel("Teammate (optional)").selectOption({ label: "Penny" });
    await expect(d.getByTestId("meeting-disclosure")).toContainText("Penny · Vixi notes (AI)");
    await shot(page, "meeting-send", info);
    await d.getByRole("button", { name: "Send to meeting" }).click();
    await expect(list).toContainText("Falcon kickoff");
    await expect(list).toContainText("Penny · Vixi notes (AI)");

    await workTab(page, info, "Teammates");
    await page.getByTestId("teammate-card").filter({ hasText: "Penny" }).click();
    await page.getByRole("button", { name: "Send Penny to a meeting" }).click();
    await expect(page.getByTestId("meeting-drawer").getByTestId("meeting-disclosure")).toContainText("Penny · Vixi notes (AI)");
    await expect(page.getByTestId("meeting-drawer").getByLabel("Teammate (optional)")).toHaveCount(0);
    await page.getByTestId("meeting-drawer").getByRole("button", { name: "Cancel" }).click();

    for (const [section, button, expectText] of [["teams", "Connect Microsoft Teams", "Tenant"], ["gchat", "Connect Google Chat", "acme-robotics.com"]] as const) {
      await page.goto(`/app/work/admin/${section}`);
      const card = page.getByTestId(`${section}-integration`);
      await expect(card).toContainText("Not connected");
      const popup = page.waitForEvent("popup");
      await card.getByRole("button", { name: button }).click();
      await (await popup).close();
      await expect(card).toContainText("Active");
      await expect(card).toContainText(expectText);
      await shot(page, `admin-${section}`, info);
      await card.getByRole("button", { name: "Remove" }).click();
      await expect(card).toContainText("Removed");
    }
  });

  test("workflows: list → describe in a sentence → graph → save → estimate → dry run → history + replay", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page);
    await workTab(page, info, "Workflows");
    await expect(page.getByTestId("workflow-row")).toHaveCount(4);
    await shot(page, "workflows", info, true);
    await page.getByRole("link", { name: "New workflow" }).first().click();
    await page.getByLabel("Describe it in a sentence").fill("Every Friday at 3pm, summarize this week's Linear issues, Mia approves, then post to #eng-weekly");
    await page.getByRole("button", { name: "Build the workflow" }).click();
    await expect(page.getByTestId("compiled")).toBeVisible();
    await expect(page.getByTestId("graph-node")).toHaveCount(5);
    await expect(page.getByTestId("compiled")).toContainText("Every Friday at 15:00");
    await shot(page, "workflow-new", info, true);
    await page.getByTestId("save-workflow").click();
    await expect(page.getByTestId("estimate")).toContainText("never billed");
    await page.getByTestId("dry-run").click();
    await expect(page.getByTestId("run-result")).toBeVisible();
    await expect(page.getByTestId("run-result").getByTestId("would-do").first()).toContainText("Nothing was sent");
    await shot(page, "workflow-dry-run", info, true);
    // An existing workflow: a failed run is not billed; replay it with the same inputs.
    await workTab(page, info, "Workflows");
    await page.getByTestId("workflow-row").filter({ hasText: "Invoice intake" }).click();
    await expect(page.getByTestId("workflow-graph")).toBeVisible();
    await shot(page, "workflow-detail", info, true);
    const failed = page.getByTestId("run-row").filter({ hasText: "Not billed" });
    await failed.click();
    const drawer = page.getByTestId("run-drawer");
    await expect(drawer).toContainText("QuickBooks timed out");
    await shot(page, "workflow-run-drawer", info);
    await drawer.getByTestId("replay").click();
    await expect(drawer).toContainText(/Waiting|Succeeded/);
  });

  test("admin: members + invite over the seat limit (402), groups, domains", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page, "owner", "/app/work/admin/members");
    await expect(page.getByTestId("seats")).toContainText("40 of 40 seats used");
    await shot(page, "admin-members", info, true);
    await page.getByRole("button", { name: "Invite people" }).click();
    const dialog = page.getByTestId("invite-dialog");
    await dialog.getByLabel("Email addresses").fill("new.engineer@acme-robotics.com");
    // Over the free seats: the owner adds the seat and sends in one step (the mock's checkout is paid at once), no 402.
    await expect(dialog.getByTestId("seat-preflight")).toContainText("1 more seat needed");
    await shot(page, "admin-invite-402", info);
    await page.getByRole("dialog").getByRole("button", { name: "Add 1 seat and invite" }).click();
    await expect(page.getByTestId("invite-result-list")).toContainText("new.engineer@acme-robotics.com");
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("invite-row").filter({ hasText: "new.engineer@acme-robotics.com" })).toBeVisible();
    await expect(page.getByTestId("seats")).toContainText("41 of 41 seats used");
    await page.goto("/app/work/admin/groups");
    await expect(page.getByText("Platform").first()).toBeVisible();
    await shot(page, "admin-groups", info, true);
    await page.goto("/app/work/admin/domains");
    const pendingDomain = page.getByTestId("domain-row").filter({ hasText: "acmerobotics.io" });
    await expect(pendingDomain.getByTestId("txt-record")).toContainText("vixi-verify=");
    await pendingDomain.getByRole("button", { name: "Check now" }).click();
    await expect(pendingDomain.getByRole("alert")).toContainText("couldn't find the record yet");
    await shot(page, "admin-domains", info, true);
  });

  test("admin: SSO form validation, save, SCIM token shown once", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page, "owner", "/app/work/admin/sso");
    const form = page.getByTestId("sso-form");
    await form.getByLabel("Issuer URL").fill("http://acme.okta.com");
    await page.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(form.getByLabel("Issuer URL")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByText("Client ID is required.")).toBeVisible();
    await shot(page, "admin-sso-errors", info, true);
    await form.getByRole("radio", { name: "SAML" }).click();
    await form.getByLabel("Entity ID").fill("http://www.okta.com/exk1");
    await form.getByLabel("Sign-in URL").fill("https://acme.okta.com/app/sso/saml");
    await form.getByLabel("Certificate").fill("not a certificate");
    await page.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(form.getByText(/BEGIN CERTIFICATE/)).toBeVisible();
    await form.getByRole("radio", { name: "OIDC" }).click();
    await form.getByLabel("Issuer URL").fill("https://acme.okta.com");
    await form.getByLabel("Client ID").fill("0oa1b2c3");
    await form.getByLabel("Client secret").fill("super-secret-value");
    await page.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(page.getByText("Single sign-on saved")).toBeVisible();
    await page.getByRole("button", { name: "Create SCIM token" }).click();
    await expect(page.getByTestId("scim-token")).toContainText("scim_");
    await expect(page.getByText("Copy it now. You won't see it again.")).toBeVisible();
    await shot(page, "admin-sso", info, true);
    await page.reload();
    await expect(page.getByTestId("sso-form")).toBeVisible();
    await expect(page.getByTestId("scim-token")).toHaveCount(0);
  });

  test("admin: exposure one-click fix, audit drawer with screenshot, policies, billing, analytics, kill switch", async ({ appPage: page }, info) => {
    await phone(page, info);
    await seed(page, "owner", "/app/work/admin/exposure");
    const critical = page.getByTestId("finding").filter({ hasText: "Customer contracts" });
    await expect(critical).toContainText("Anyone with the link");
    await shot(page, "admin-exposure", info, true);
    await expect(page.getByTestId("exposure-headline")).toContainText("overshared items found");
    await expect(page.getByTestId("exposure-top").getByRole("listitem")).toHaveCount(6);
    await critical.getByRole("button", { name: "Fix: Limit to Acme Robotics" }).click();
    await expect(critical.getByTestId("finding-fixed")).toContainText("Share removed");
    const guest = page.getByTestId("finding").filter({ hasText: "#proj-falcon" });
    await guest.getByRole("button", { name: "Ignore" }).click();
    await expect(guest.getByTestId("finding-ignored")).toBeVisible();
    await expect(page.getByTestId("exposure-top").getByRole("listitem")).toHaveCount(4);

    await page.goto("/app/work/admin/audit");
    await expect(page.getByTestId("audit-row").first()).toBeVisible();
    await expect(page.getByTestId("audit-row").filter({ hasText: "fixed an exposure: Customer contracts" })).toHaveCount(1);
    await shot(page, "admin-audit", info, true);
    await page.getByTestId("audit-row").filter({ hasText: "browser.fill" }).click();
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer.getByRole("img", { name: "Screenshot of the step" })).toBeVisible();
    await expect(drawer).toContainText("Ivy");
    await shot(page, "admin-audit-drawer", info);
    await page.keyboard.press("Escape");

    for (const section of ["policies", "billing", "analytics", "kill"]) {
      await page.goto(`/app/work/admin/${section}`);
      await expect(page.locator("[data-testid=work-nav] ~ * .skel")).toHaveCount(0, { timeout: 10_000 });
      await shot(page, `admin-${section}`, info, true);
    }
    await page.getByRole("button", { name: "Stop everything" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Stop everything" })).toBeDisabled();
    await page.getByTestId("kill-confirm").fill("Acme Robotics");
    await page.getByRole("dialog").getByRole("button", { name: "Stop everything" }).click();
    await expect(page.getByTestId("kill-result")).toContainText("Every teammate and workflow is stopped");
  });

  test("viewer: joins by invite link, gets Ask only", async ({ appPage: owner, browser }, info) => {
    await phone(owner, info);
    await seed(owner, "owner", "/app/work/admin/members");
    // The invite is for the email the viewer signs up with (control checks it).
    const ctx = await newContext(browser, info.project.use as Parameters<typeof newContext>[1]);
    const page = await ctx.newPage();
    await phone(page, info);
    const viewerEmail = await signUpFresh(page, info, "viewer-join");
    await owner.getByRole("button", { name: "Invite people" }).click();
    await owner.getByTestId("invite-dialog").getByLabel("Email addresses").fill(viewerEmail);
    await owner.getByTestId("invite-dialog").getByLabel("Role").selectOption("viewer");
    await owner.getByRole("dialog").getByRole("button", { name: "Send invites" }).click();
    await expect(owner.getByTestId("invite-row").filter({ hasText: viewerEmail })).toBeVisible();
    const { token } = await (await fetch(`${API}/__mock/work/invite-token?email=${encodeURIComponent(viewerEmail)}`)).json() as { token: string };

    await page.goto(`/app/work/join?token=${token}`);
    await shot(page, "join", info);
    await page.getByRole("button", { name: "Accept invite" }).click();
    await expect(page.getByRole("heading", { name: "Welcome to Acme Robotics" })).toBeVisible();
    await page.getByRole("button", { name: "Ask a question" }).click();
    await expect(page).toHaveURL(/\/app\/work\/ask/);
    const nav = page.getByRole("navigation", { name: "Work areas" }).filter({ visible: true });
    await expect(nav.getByRole("link")).toHaveText(["Ask"]);
    await page.goto("/app/work");
    await expect(page).toHaveURL(/\/app\/work\/ask/);
    await page.getByRole("button", { name: "Do we have SOC 2 Type II?" }).click();
    await expect(page.getByTestId("answer")).toContainText("SOC 2 Type II");
    await expect(page.getByRole("button", { name: "Save as verified answer" })).toHaveCount(0);
    await shot(page, "ask-viewer", info);
    await page.goto("/app/work/admin/members");
    await expect(page.getByText(/don.t have access/i)).toBeVisible();
    await ctx.close();
  });
});

void API;
