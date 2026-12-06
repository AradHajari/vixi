// Files in chat (docs/FILES.md) through the redesigned app: attach (file input, paste), upload progress (single-shot
// and chunked > 1 MiB with adaptive chunk sizes), remove, send, user-bubble chips, assistant file cards + inline images, download, lightbox,
// MEDIA:/path lines, and chips after a history reload. Mock-only: the reply that shares files is the mock's
// deterministic "agent" (attachments or "make a file" → report.pdf card + inline chart).
import { evidenceDir } from "./evidence";
import type { Page, TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, expect, test } from "./fixtures";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");
const MiB = 1024 * 1024;
const EVIDENCE = evidenceDir("attachments-web", join(process.cwd(), "../../docs/test-report-native/evidence/attachments/web"));
async function shot(page: Page, info: TestInfo, name: string) {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, `${info.project.name}-${name}.png`) });
}

const assistant = (page: Page) => page.locator('li[data-role="assistant"]');
const userMsg = (page: Page) => page.locator('li[data-role="user"]');
const chips = (page: Page) => page.getByTestId("composer-form").getByTestId("file-chip");
const fileCard = (scope: ReturnType<Page["locator"]>, name: string) => scope.locator(".files-chip").filter({ hasText: name });

async function newChat(page: Page) {
  await page.goto("/app");
  await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
  // A new chat keeps its unsent attachments on purpose (drafts are never lost), so a test that left chips behind
  // would hand them to the next one: start clean through each chip's own Remove button.
  for (let n = await chips(page).count(); n > 0; n = await chips(page).count()) {
    await chips(page).first().getByRole("button", { name: /^Remove / }).click();
    await expect(chips(page)).toHaveCount(n - 1);
  }
}

async function pick(page: Page, files: Array<{ name: string; mimeType: string; buffer: Buffer }>) {
  await page.getByTestId("composer-file-input").setInputFiles(files);
}

/** Dispatches a real drag-and-drop of `files` onto the conversation (DataTransfer built in the page). */
async function dropFiles(page: Page, files: Array<{ name: string; type: string; b64: string }>, opts: { drop?: boolean } = {}) {
  await page.getByTestId("conversation").evaluate((el, { files, drop }) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    el.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    el.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (drop) el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { files, drop: opts.drop ?? true });
}

test.describe("files in chat", () => {
  // The negative case provokes a 415 and a dropped connection on purpose.
  test.use({ allowConsole: [/status of 415|ERR_INTERNET_DISCONNECTED|Failed to load resource/] });
  test.describe.configure({ timeout: REPLY_TIMEOUT * 3 + BOOT_TIMEOUT });
  test.skip(!MOCK, "the file-sharing reply is the mock agent's (attachments → report.pdf + chart); live runs depend on the model");

  test("attach a PNG + a PDF, send, chips, reply card + inline image, download, lightbox, reload", async ({ appPage: page }) => {
    await newChat(page);
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/u/hermes-cloud/files")) posts.push(new URL(r.url()).pathname); });
    let chatBody: { message?: string; attachments?: string[] } | null = null;
    page.on("request", (r) => { if (r.url().includes("/chat/stream")) chatBody = r.postDataJSON(); });

    await pick(page, [{ name: "photo.png", mimeType: "image/png", buffer: PNG }, { name: "brief.pdf", mimeType: "application/pdf", buffer: PDF }]);
    await expect(chips(page)).toHaveCount(2);
    for (const c of await chips(page).all()) await expect(c).toHaveAttribute("data-state", "done", { timeout: 20_000 });
    expect(posts.filter((p) => p === "/u/hermes-cloud/files")).toHaveLength(2); // single-shot uploads

    await page.getByLabel("Message Vixi").fill("Please summarize these");
    const sent = page.waitForRequest((r) => r.url().includes("/chat/stream"));
    await page.getByRole("button", { name: "Send" }).click();
    await sent;
    await expect(chips(page)).toHaveCount(0);
    const user = userMsg(page).last();
    await expect(user).toContainText("Please summarize these");
    await expect(user.getByTestId("file-chip")).toHaveCount(2);
    // The message shows at once; the stream request follows (a new chat makes its session first).
    await expect.poll(() => chatBody).not.toBeNull();
    expect(chatBody!.message).toBe("Please summarize these");
    expect(chatBody!.attachments).toHaveLength(2);

    const reply = assistant(page).last();
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply.getByTestId("assistant-text")).toContainText("photo.png");
    await expect(reply.getByTestId("assistant-text")).toContainText("brief.pdf");
    await expect(reply.getByTestId("assistant-text")).not.toContainText("hermes-file:");
    const card = fileCard(reply, "report.pdf");
    await expect(card).toBeVisible();
    const img = reply.locator("img.md-img-el");
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute("src", /^blob:/);
    expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(240);

    // Opening a non-image file shows it in the in-app preview (PDF pages), never a new tab.
    await card.locator(".files-chip-main").click();
    const doc = page.locator(".files-preview[role=dialog]");
    await expect(doc).toBeVisible();
    await expect(doc.locator(".files-pdf-page canvas").first()).toBeVisible({ timeout: 15_000 });
    await expect(doc).toContainText("Page 1 of 1");
    await page.keyboard.press("Escape");
    await expect(doc).toBeHidden();

    // Lightbox: full size, closes with Esc.
    await img.click();
    const box = page.locator(".files-viewer");
    await expect(box).toBeVisible();
    await expect(box.locator("img.files-viewer-img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();

    // History: the <attachments> block is stripped and turned back into chips; cards and images render again.
    await page.reload();
    const hu = userMsg(page).last();
    await expect(hu).toContainText("Please summarize these", { timeout: 30_000 });
    await expect(hu.getByTestId("file-chip")).toHaveCount(2);
    await expect(hu).not.toContainText("attachments");
    await expect(fileCard(assistant(page).last(), "report.pdf")).toBeVisible();
    await expect(assistant(page).last().locator("img.md-img-el")).toBeVisible();

    // "Looked at <file>": the file_inspect row names the file and shows a thumbnail of what was opened.
    const strip = assistant(page).last().getByTestId("steps-line").first();
    if (await strip.isVisible()) await strip.click();
    const looked = assistant(page).last().getByTestId("tool-pill").filter({ hasText: "Looked at photo.png" });
    await expect(looked).toBeVisible();
    await expect(looked.getByTestId("looked-thumbs").locator("img")).toHaveCount(1);
    await shot(page, test.info(), "looked-at-row");
  });

  test("files-only message, paste, remove (aborts), send gating", async ({ appPage: page }) => {
    await newChat(page);
    const send = page.getByTestId("send"); // an empty composer shows the dictate face; the send button stays in the DOM, disabled
    await expect(send).toBeDisabled();

    await pick(page, [{ name: "dropped.png", mimeType: "image/png", buffer: PNG }]);
    await expect(chips(page).first()).toHaveAttribute("data-state", "done", { timeout: 20_000 });

    // Paste a file into the composer.
    await page.getByLabel("Message Vixi").evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "pasted.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
    }, PNG.toString("base64"));
    await expect(chips(page)).toHaveCount(2);

    // A slow upload keeps Send disabled; removing it aborts the request.
    let release: () => void = () => undefined;
    await page.route("**/u/hermes-cloud/files?name=slow.txt*", async (route) => {
      await new Promise<void>((r) => { release = r; });
      await route.continue().catch(() => undefined);
    });
    await pick(page, [{ name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("slow") }]);
    await expect(chips(page)).toHaveCount(3);
    await expect(page.getByRole("progressbar", { name: "Uploading slow.txt" })).toBeVisible();
    await expect(send).toBeDisabled();
    await page.getByRole("button", { name: "Remove slow.txt" }).click();
    await expect(chips(page)).toHaveCount(2);
    release();
    await expect(send).toBeEnabled();
    await page.getByRole("button", { name: "Remove pasted.png" }).click();
    await expect(chips(page)).toHaveCount(1);

    // Files only (no text) is a valid message.
    await send.click();
    const user = userMsg(page).last();
    await expect(user.getByTestId("file-chip")).toHaveCount(1);
    const reply = assistant(page).last();
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(reply.getByTestId("assistant-text")).toContainText("dropped.png");
    await expect(reply.locator(".files-chip")).toHaveCount(1);
  });

  test("a file over 1 MiB uploads in adaptive chunks with progress, then Finishing", async ({ appPage: page }) => {
    await newChat(page);
    const puts: string[] = [];
    page.on("request", (r) => { if (r.method() === "PUT" && r.url().includes("/u/hermes-cloud/files/uploads/")) puts.push(new URL(r.url()).search); });
    // Slow the chunks a little so the progress is observable.
    await page.route("**/u/hermes-cloud/files/uploads/*?offset=*", async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue(); });
    // Hold /complete so the "Finishing…" state (all bytes sent, server still checking) is observable.
    await page.route("**/u/hermes-cloud/files/uploads/*/complete", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    const big = Buffer.alloc(9 * MiB + 123, 7);
    await pick(page, [{ name: "big.bin", mimeType: "application/octet-stream", buffer: big }]);
    await expect(page.getByRole("progressbar", { name: "Uploading big.bin" })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Finishing…" })).toBeVisible({ timeout: 60_000 });
    await expect(chips(page).first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    // First chunk is 256 KiB; later sizes follow the measured throughput (64 KiB multiples, at most the server's 8 MiB).
    const offsets = puts.map((q) => Number(new URLSearchParams(q).get("offset")));
    expect(offsets.slice(0, 2)).toEqual([0, 256 * 1024]);
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i]!).toBeGreaterThan(offsets[i - 1]!);
      expect(offsets[i]! - offsets[i - 1]!).toBeLessThanOrEqual(8 * MiB);
    }
    await page.getByLabel("Message Vixi").fill("what is in this file?");
    await page.keyboard.press("Enter");
    await expect(userMsg(page).last().getByTestId("file-chip")).toHaveCount(1);
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
  });

  test("one attach control: the + menu has Files and Photos, no second image button; pick through the menu", async ({ appPage: page }, info) => {
    await newChat(page);
    const form = page.getByTestId("composer-form");
    await expect(form.getByRole("button", { name: /photos|images/i })).toHaveCount(0);
    await form.getByRole("button", { name: "Attach" }).click();
    await expect(page.getByTestId("attach-files")).toBeVisible();
    // Touch screens list Photos separately (camera roll sheet); with a mouse one "Files and photos" entry does both.
    const touch = info.project.name === "mobile";
    await expect(page.getByTestId("attach-photos")).toHaveCount(touch ? 1 : 0);
    await shot(page, info, "menu");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId(touch ? "attach-photos" : "attach-files").click();
    const fc = await chooser;
    expect(fc.isMultiple()).toBe(true);
    await fc.setFiles([{ name: "menu.png", mimeType: "image/png", buffer: PNG }]);
    await expect(chips(page).first()).toHaveAttribute("data-state", "done", { timeout: 20_000 });
    await shot(page, info, "picked");
  });

  test("drag-and-drop, HEIC without a MIME type, cancel mid-upload, send with text", async ({ appPage: page }, info) => {
    await newChat(page);
    // A new chat keeps attachments that were added and never sent (drafts stick, on purpose): an earlier test of this
    // account left one here. Start clean through each chip's own Remove button, so "one chip after one drop" holds.
    for (let n = await chips(page).count(); n > 0; n = await chips(page).count()) {
      await chips(page).first().getByRole("button", { name: /^Remove / }).click();
      await expect(chips(page)).toHaveCount(n - 1);
    }
    const mimes: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/u/hermes-cloud/files?")) mimes.push(new URL(r.url()).searchParams.get("mime") ?? ""); });
    await dropFiles(page, [{ name: "IMG_0001.HEIC", type: "", b64: PNG.toString("base64") }], { drop: false });
    await shot(page, info, "drag-over");
    await dropFiles(page, [{ name: "IMG_0001.HEIC", type: "", b64: PNG.toString("base64") }]);
    await expect(chips(page).first()).toHaveAttribute("data-state", "done", { timeout: 20_000 });
    expect(mimes).toEqual(["image/heic"]);

    await page.route("**/u/hermes-cloud/files?name=cancel.txt*", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => undefined); });
    await pick(page, [{ name: "cancel.txt", mimeType: "text/plain", buffer: Buffer.from("x") }]);
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await shot(page, info, "uploading");
    await page.getByRole("button", { name: "Remove cancel.txt" }).click();
    await expect(chips(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await page.getByLabel("Message Vixi").fill("here is a photo");
    await page.keyboard.press("Enter");
    await expect(userMsg(page).last()).toContainText("here is a photo");
    await expect(userMsg(page).last().getByTestId("file-chip")).toHaveCount(1);
  });

  test("negative: server error then retry, network down, more than 20 files", async ({ appPage: page }, info) => {
    await newChat(page);
    let fail = true;
    await page.route("**/u/hermes-cloud/files?name=bad.txt*", async (route) => {
      if (fail) { fail = false; await route.fulfill({ status: 415, contentType: "application/json", body: JSON.stringify({ error: { message: "This file type is not supported." } }) }); } else await route.continue();
    });
    await pick(page, [{ name: "bad.txt", mimeType: "text/plain", buffer: Buffer.from("x") }]);
    await expect(chips(page).first()).toHaveAttribute("data-state", "error");
    await expect(page.getByText(/This file type is not supported/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await shot(page, info, "error");
    await page.getByRole("button", { name: /^(Retry|Try again)/ }).click();
    await expect(chips(page).first()).toHaveAttribute("data-state", "done", { timeout: 20_000 });
    await page.getByRole("button", { name: "Remove bad.txt" }).click();

    await page.route("**/u/hermes-cloud/files?name=offline.txt*", (route) => route.abort("connectionfailed"));
    await pick(page, [{ name: "offline.txt", mimeType: "text/plain", buffer: Buffer.from("x") }]);
    await expect(page.getByText(/“offline.txt” didn’t upload/)).toBeVisible({ timeout: 20_000 });
    await expect(chips(page).filter({ hasText: "offline.txt" })).toHaveAttribute("data-state", "error");
    await shot(page, info, "offline");
    await page.unroute("**/u/hermes-cloud/files?name=offline.txt*");
    await page.getByRole("button", { name: /^(Retry|Try again)/ }).click();
    await expect(chips(page).filter({ hasText: "offline.txt" })).toHaveAttribute("data-state", "done", { timeout: 20_000 });
    await page.getByRole("button", { name: "Remove offline.txt" }).click();

    await pick(page, Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("x") })));
    await expect(chips(page)).toHaveCount(20, { timeout: 15_000 });
    await expect(page.getByText(/up to 20 files/)).toBeVisible();
    await shot(page, info, "limit");
  });

  test("more than 12 images: a one-line notice, none with 12", async ({ appPage: page }, info) => {
    await newChat(page);
    const png = (i: number) => ({ name: `p${i}.png`, mimeType: "image/png", buffer: PNG });
    await pick(page, Array.from({ length: 12 }, (_, i) => png(i)));
    await expect(chips(page)).toHaveCount(12);
    await expect(page.getByTestId("image-limit-notice")).toHaveCount(0);
    await pick(page, [png(12)]);
    await expect(page.getByTestId("image-limit-notice")).toHaveText("The assistant sees 12 images at once and opens the rest when asked.");
    await shot(page, info, "image-notice");
    await page.getByRole("button", { name: "Remove p12.png" }).click();
    await expect(page.getByTestId("image-limit-notice")).toHaveCount(0);
  });

  test("'make a file' without attachments, and MEDIA:/path lines become files", async ({ appPage: page }) => {
    await newChat(page);
    await page.getByLabel("Message Vixi").fill("Please make a file for me");
    await page.keyboard.press("Enter");
    const reply = assistant(page).last();
    await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(fileCard(reply, "report.pdf")).toBeVisible();

    await page.getByLabel("Message Vixi").fill("show me the media tag");
    await page.keyboard.press("Enter");
    const media = assistant(page).last();
    await expect(media).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
    await expect(media.locator(".files-card").filter({ hasText: "plot.png" })).toBeVisible();
    await expect(media.getByTestId("assistant-text")).not.toContainText("MEDIA:");
  });

  test("Files page: every chat's files, search, delete with Undo, preview", async ({ appPage: page }) => {
    await newChat(page);
    await pick(page, [
      { name: "qa-memo.pdf", mimeType: "application/pdf", buffer: PDF },
      { name: "qa-table.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") },
    ]);
    await expect(page.getByTestId("composer-form").locator('[data-testid="file-chip"][data-state="done"]')).toHaveCount(2, { timeout: 30_000 });
    // An empty file is refused before it uploads.
    await pick(page, [{ name: "qa-empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) }]);
    await expect(page.getByText("“qa-empty.txt” is empty, so there’s nothing to send.")).toBeVisible();
    await expect(chips(page)).toHaveCount(2);
    await page.getByLabel("Message Vixi").fill("Keep these");
    await page.getByLabel("Message Vixi").press("Enter");
    await expect(assistant(page).last()).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });

    await page.goto("/app/files");
    const tiles = page.getByTestId("files-tile");
    await expect(tiles.filter({ hasText: "qa-memo.pdf" })).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(tiles.filter({ hasText: "qa-table.csv" })).toBeVisible();

    await page.getByTestId("files-search").fill("memo");
    await expect(tiles).toHaveCount(1);
    await page.getByTestId("files-search").fill("");

    // Delete, Undo brings it back; delete again and it stays gone after a reload.
    const table = tiles.filter({ hasText: "qa-table.csv" });
    await table.focus();
    await page.keyboard.press("Delete");
    await expect(table).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(tiles.filter({ hasText: "qa-table.csv" })).toBeVisible();
    await tiles.filter({ hasText: "qa-table.csv" }).focus();
    await page.keyboard.press("Delete");
    await expect(tiles.filter({ hasText: "qa-table.csv" })).toHaveCount(0);
    await page.reload();
    await expect(tiles.filter({ hasText: "qa-memo.pdf" })).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(tiles.filter({ hasText: "qa-table.csv" })).toHaveCount(0);

    // Preview opens in the app.
    await tiles.filter({ hasText: "qa-memo.pdf" }).click();
    await expect(page.locator(".files-preview[role=dialog]")).toBeVisible();
  });
});
