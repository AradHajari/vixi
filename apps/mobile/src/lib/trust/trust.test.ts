import type { Connection, ToolCall } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { summarizeToday } from "./activity";
import { redact, safeClip } from "./redact";
import { buildReport, mailtoUrl, reportDisclosure, reportText, screenshotAllowed, scrubRoute, SCREENSHOT_MAX_B64, toPayload, type ReportEnv } from "./report";
import { createShakeDetector, type Sample } from "./shake";
import { append, entryFor, LOG_MAX, startOfDay } from "./trustLog";

const call = (name: string, args: Record<string, unknown> | null = {}, preview: string | null = null): ToolCall =>
  ({ id: name + Math.random(), name, args, preview, status: "done", startedAt: 1, endedAt: 2, textOffset: 0 });
const conn = (id: string, name: string, state: Connection["state"] = "connected"): Connection =>
  ({ id, name, kind: "oauth", icon: id, state, account: `${id}@x.com`, unlocks: [], configured: true }) as Connection;

describe("summarizeToday", () => {
  const since = 1_000;
  const log = [
    entryFor({ runId: "r1", requestId: "q1", command: "rm -rf build", description: "Delete the build folder" }, "once", "s1", 2_000),
    entryFor({ runId: "r2", requestId: "q2", command: "ls", description: "List files" }, "always", "s1", 3_000),
    entryFor({ runId: "r3", requestId: "q3", command: "curl x", description: "Download a file" }, "deny", "s1", 4_000),
    entryFor({ runId: "r0", requestId: "q0", command: "old", description: "Yesterday" }, "once", "s1", 500),
  ];
  const chats = [{
    sessionId: "s1", title: "t", calls: [
      call("read_file", { path: "/Users/me/Documents/taxes.pdf" }),
      call("read_file", { path: "/Users/me/Documents/taxes.pdf" }),
      call("write_file", { path: "/Users/me/notes.txt" }),
      call("terminal", { command: "uname -a" }),
      call("terminal", { command: "pwd" }),
      call("mcp_gmail_list_threads", {}),
      call("web_extract", { url: "https://www.booking.com/x" }),
      call("user_browser_open", { url: "https://bank.example.com/login" }),
      call("browser_open", { url: "https://news.example.org" }),
      call("tool_search", {}), call("_thinking", {}),
    ],
  }, { sessionId: "s2", title: "u", calls: [call("read_file", { path: "C:\\docs\\taxes.pdf" })] }];

  const s = summarizeToday({ chats, log, connections: [conn("gmail", "Gmail"), conn("notion", "Notion"), conn("slack", "Slack", "not_connected")], since });

  it("counts files, commands and approvals for today only", () => {
    expect(s.filesRead).toEqual([{ name: "taxes.pdf", chats: 2 }]);
    expect(s.filesChanged).toEqual([{ name: "notes.txt", chats: 1 }]);
    expect(s.commands).toBe(2);
    expect(s.approvals.map((a) => a.summary)).toEqual(["Download a file", "List files", "Delete the build folder"]);
    expect(s.approvedCount).toBe(2);
    expect(s.deniedCount).toBe(1);
    expect(s.alwaysCount).toBe(1);
  });
  it("groups apps, marks connected ones and your own browser, ignores plumbing", () => {
    const ids = s.apps.map((a) => a.id);
    expect(ids).toContain("computer");
    expect(ids).toContain("gmail");
    expect(ids).toContain("browser:own");
    expect(ids).toContain("booking.com");
    expect(ids).toContain("news.example.org");
    expect(ids).not.toContain("meta");
    expect(s.apps.find((a) => a.id === "gmail")).toMatchObject({ connectionId: "gmail", kind: "service" });
    expect(s.apps.find((a) => a.id === "browser:own")!.ownBrowser).toBe(true);
    expect(s.apps[0]!.id).toBe("computer"); // computer access first
  });
  it("lists every connected app as switch-off-able and flags the ones used today", () => {
    expect(s.access).toEqual([
      { connectionId: "gmail", name: "Gmail", account: "gmail@x.com", usedToday: true },
      { connectionId: "notion", name: "Notion", account: "notion@x.com", usedToday: false },
    ]);
  });
  it("writes a plain headline and an empty state", () => {
    expect(s.headline).toBe("Today Vixi used 5 apps and sites, read 1 file, changed 1 file and ran 2 commands. You approved 2 actions.");
    const e = summarizeToday({ chats: [], log: [], connections: [], since });
    expect(e.empty).toBe(true);
    expect(e.headline).toBe("Vixi hasn't touched anything today.");
  });
});

describe("approval log", () => {
  it("dedupes, caps and redacts", () => {
    const e1 = entryFor({ runId: "r", requestId: "q", command: "curl -H 'Authorization: Bearer abcdefghijklmnop' x", description: "" }, "once", null, 1);
    expect(e1.command).not.toContain("abcdefghijklmnop");
    let log = append([], e1);
    expect(append(log, e1)).toBe(log);
    for (let i = 0; i < LOG_MAX + 10; i++) log = append(log, entryFor({ runId: `r${i}`, requestId: null, command: "x", description: "d" }, "once", null, i));
    expect(log).toHaveLength(LOG_MAX);
  });
  it("startOfDay is local midnight", () => {
    const t = new Date(2026, 9, 19, 15, 30).getTime();
    expect(new Date(startOfDay(t)).getHours()).toBe(0);
    expect(startOfDay(t)).toBeLessThanOrEqual(t);
  });
});

describe("redact", () => {
  it("hides tokens, passwords, keys and card numbers", () => {
    expect(redact("Authorization: Bearer abc123def456ghi")).not.toMatch(/abc123def456ghi/);
    expect(redact("password=hunter2hunter2")).toBe("password=[hidden]");
    expect(redact("key sk-live_abcdefghijklmnop1234")).toBe("key [hidden]");
    expect(redact("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstu")).toBe("[hidden]");
    expect(redact("card 4242 4242 4242 4242 ok")).toBe("card [hidden] ok");
    expect(redact("https://x.dev/cb?code=abcd1234&state=1")).toBe("https://x.dev/cb?code=[hidden]&state=1");
    expect(redact("plain words stay")).toBe("plain words stay");
    expect(safeClip("a  b\nc", 10)).toBe("a b c");
    expect(safeClip("x".repeat(30), 10)).toHaveLength(10);
  });
});

describe("report", () => {
  const env: ReportEnv = { appVersion: "0.1.0", build: "12", platform: "ios", osVersion: "26.1", device: "Alex's iPhone", locale: "en-CA", online: false, screen: "/session/abc123def456", signedIn: true, instanceStatus: "running" };
  it("builds a report without secrets and with a scrubbed route", () => {
    const r = buildReport({ id: "rep1", note: "It froze. token=supersecretvalue123", env, now: Date.UTC(2026, 9, 19) });
    expect(r.note).toBe("It froze. token=[hidden]");
    expect(r.env.screen).toBe("/session/:id");
    expect(r.at).toBe("2026-10-19T00:00:00.000Z");
    expect(JSON.stringify(toPayload(r))).not.toMatch(/supersecret|authorization|refresh/i);
    expect(toPayload(r)).not.toHaveProperty("screenshot");
  });
  it("attaches a screenshot only when it is small enough", () => {
    const ok = buildReport({ id: "a", note: "x", env, screenshot: { mime: "image/jpeg", base64: "AAAA" } });
    expect(ok.screenshot).toBeDefined();
    const big = buildReport({ id: "a", note: "x", env, screenshot: { mime: "image/jpeg", base64: "A".repeat(SCREENSHOT_MAX_B64 + 1) } });
    expect(big.screenshot).toBeUndefined();
  });
  it("never takes a screenshot of sign-in, payments, pairing or approval screens", () => {
    for (const s of ["/sign-in", "/auth/callback", "/payments/abc", "/billing", "/computers", "/computers/pair", "/activity"]) expect(screenshotAllowed(s), s).toBe(false);
    for (const s of ["/", "/settings", "/session/abc", "/c/xyz"]) expect(screenshotAllowed(s), s).toBe(true);
  });
  it("the sheet text says exactly what is attached", () => {
    const withShot = reportDisclosure(env, true, true);
    expect(withShot).toMatch(/screenshot above/);
    expect(withShot).toMatch(/can show anything on your screen, including chats/);
    expect(withShot).not.toMatch(/Never your password, chats or files/);
    const without = reportDisclosure(env, false, false);
    expect(without).toMatch(/No screenshot/);
    expect(without).toContain("Vixi AI 0.1.0 (12)");
    expect(without).toContain("offline");
  });
  it("makes clipboard text and a mailto link", () => {
    const r = buildReport({ id: "rep1", note: "Crash on open", env, now: 0 });
    const t = reportText(r);
    expect(t).toContain("App: Vixi AI 0.1.0 (12)");
    expect(t).toContain("Device: Alex's iPhone · iOS 26.1");
    expect(t).toContain("Online: no");
    const m = mailtoUrl(r);
    expect(m.startsWith("mailto:support@tavix.dev?subject=")).toBe(true);
    expect(decodeURIComponent(m)).toContain("Crash on open");
  });
  it("scrubs routes", () => {
    expect(scrubRoute("/session/new")).toBe("/session/new");
    expect(scrubRoute("/learn/quiz/9f3c2a10-aaaa-bbbb")).toBe("/learn/quiz/:id");
    expect(scrubRoute("/c/abcdefghijklmnopqrstu?x=1")).toBe("/c/:id");
  });
});

describe("shake detector", () => {
  const run = (samples: Sample[]) => { let n = 0; const d = createShakeDetector(() => n++); samples.forEach((s) => d.push(s)); return n; };
  const rest = (t: number): Sample => ({ x: 0, y: 0, z: -1, t });
  const swing = (t: number, k: number): Sample => ({ x: k % 2 ? 2 : -2, y: 0, z: -1, t });
  it("fires on a real shake", () => {
    expect(run([rest(0), ...[1, 2, 3, 4, 5].map((k) => swing(k * 100, k))])).toBe(1);
  });
  it("ignores resting, a single bump and slow movement", () => {
    expect(run(Array.from({ length: 30 }, (_, i) => rest(i * 100)))).toBe(0);
    expect(run([rest(0), swing(100, 1), rest(200), rest(300)])).toBe(0);
    expect(run([rest(0), ...[1, 2, 3, 4].map((k) => swing(k * 900, k))])).toBe(0); // too slow
    expect(run([rest(0), ...[1, 2, 3, 4, 5].map((k) => ({ x: 0.3 * (k % 2 ? 1 : -1), y: 0, z: -1, t: k * 100 }))])).toBe(0); // gentle
  });
  it("does not fire twice during the cooldown", () => {
    const burst = (t0: number) => [1, 2, 3, 4, 5].map((k) => swing(t0 + k * 100, k));
    expect(run([rest(0), ...burst(0), ...burst(800)])).toBe(1);
    expect(run([rest(0), ...burst(0), rest(1500), ...burst(5000)])).toBe(2);
  });
});
