// Realistic workspace feeds for tests and previews: a cloud-browser flight search (ref-based clicks, screenshots),
// a user-Chrome checkout (x/y clicks), and a terminal + search turn. Mirrors packages/mock-api/src/scenarios.ts.
import type { ToolCall } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";

const svg = (body: string) =>
  "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800" font-family="Inter, Helvetica, Arial, sans-serif">${body}</svg>`,
  );

export function flightsPage(step: "home" | "filled" | "results"): string {
  const rows = [
    ["TAP Air Portugal", "08:05 → 19:40", "Nonstop · 6h 35m", "CA$612"],
    ["Air Canada", "18:30 → 07:15", "Nonstop · 6h 45m", "CA$689"],
    ["Air Transat", "21:10 → 10:05", "Nonstop · 6h 55m", "CA$548"],
    ["Lufthansa", "16:20 → 11:30", "1 stop · 14h 10m", "CA$731"],
  ];
  const header = `<rect width="1280" height="800" fill="#f6f7f9"/><rect width="1280" height="72" fill="#fff"/><text x="40" y="45" font-size="24" font-weight="700" fill="#1a73e8">Flights</text>
  <rect x="40" y="100" width="1200" height="${step === "results" ? 120 : 260}" rx="16" fill="#fff" stroke="#e3e5e8"/>
  <rect x="70" y="130" width="340" height="56" rx="10" fill="#f1f3f4"/><text x="90" y="165" font-size="18" fill="#3c4043">Montréal (YUL)</text>
  <rect x="430" y="130" width="340" height="56" rx="10" fill="#f1f3f4"/><text x="450" y="165" font-size="18" fill="${step === "home" ? "#9aa0a6" : "#3c4043"}">${step === "home" ? "Where to?" : "Lisbon (LIS)"}</text>
  <rect x="790" y="130" width="250" height="56" rx="10" fill="#f1f3f4"/><text x="810" y="165" font-size="18" fill="#3c4043">Fri, Oct 23</text>
  <rect x="1060" y="130" width="150" height="56" rx="28" fill="#1a73e8"/><text x="1100" y="165" font-size="18" font-weight="600" fill="#fff">Search</text>`;
  if (step !== "results") return svg(header);
  const list = rows.map((r, i) => `<g transform="translate(40 ${250 + i * 120})"><rect width="1200" height="104" rx="14" fill="#fff" stroke="#e3e5e8"/>
    <circle cx="48" cy="52" r="20" fill="${["#c8102e", "#d52b1e", "#1b3e8f", "#05164d"][i]}"/><text x="88" y="46" font-size="20" font-weight="600" fill="#202124">${r[1]}</text>
    <text x="88" y="74" font-size="15" fill="#5f6368">${r[0]}</text><text x="620" y="58" font-size="16" fill="#3c4043">${r[2]}</text>
    <text x="1080" y="60" font-size="22" font-weight="700" fill="#188038">${r[3]}</text></g>`).join("");
  return svg(header + list);
}

export function checkoutPage(): string {
  return svg(`<rect width="1280" height="800" fill="#fff"/><rect width="1280" height="64" fill="#0b0b10"/><text x="40" y="41" font-size="22" font-weight="700" fill="#fff">bookshop.example</text>
  <text x="80" y="140" font-size="32" font-weight="700" fill="#111">Your basket</text>
  <rect x="80" y="180" width="700" height="140" rx="14" fill="#f5f5f7"/><rect x="104" y="200" width="70" height="100" rx="6" fill="#5b4ff5"/>
  <text x="200" y="240" font-size="20" font-weight="600" fill="#111">The Design of Everyday Things</text><text x="200" y="272" font-size="16" fill="#666">Don Norman · Paperback</text>
  <text x="680" y="250" font-size="20" font-weight="700" fill="#111">$24.99</text>
  <rect x="840" y="180" width="360" height="240" rx="14" fill="#f5f5f7"/><text x="870" y="230" font-size="18" fill="#444">Subtotal</text><text x="1100" y="230" font-size="18" fill="#111">$24.99</text>
  <text x="870" y="270" font-size="18" fill="#444">Shipping</text><text x="1110" y="270" font-size="18" fill="#111">Free</text>
  <rect x="870" y="330" width="300" height="56" rx="28" fill="#0b0b10"/><text x="955" y="365" font-size="18" font-weight="600" fill="#fff">Check out</text>`);
}

export const SNAPSHOT_FLIGHTS = `- banner
  - link "Flights" [ref=e1]
- main
  - combobox "Where from?" [ref=e4]: Montréal (YUL)
  - combobox "Where to?" [ref=e5]
  - button "Fri, Oct 23" [ref=e6]
  - button "Search" [ref=e7]`;

type Spec = { name: string; args: Record<string, unknown>; preview?: string; ms: number; result?: ToolCall["result"] };

function calls(prefix: string, t0: number, specs: Spec[], running = -1): ToolCall[] {
  let t = t0;
  return specs.map((s, i) => {
    const start = t;
    t += s.ms + 180;
    const status: ToolCall["status"] = running >= 0 && i === running ? "running" : "done";
    return {
      id: `${prefix}${i}`, name: s.name, args: s.args, preview: s.preview ?? null, status,
      startedAt: start, endedAt: status === "running" ? null : start + s.ms, textOffset: 60,
      ...(status === "running" ? {} : { result: s.result }),
    };
  });
}

export const FLIGHT_SPECS: Spec[] = [
  { name: "browser_navigate", args: { url: "https://www.google.com/travel/flights" }, preview: "google.com/travel/flights", ms: 1100,
    result: { json: { success: true, url: "https://www.google.com/travel/flights", title: "Google Flights" }, images: [flightsPage("home")], ok: true } },
  { name: "browser_snapshot", args: {}, ms: 600, result: { json: { success: true, snapshot: SNAPSHOT_FLIGHTS }, ok: true } },
  { name: "browser_click", args: { ref: "@e5" }, preview: "Where to?", ms: 700, result: { json: { success: true, clicked: "e5" }, ok: true } },
  { name: "browser_type", args: { ref: "@e5", text: "Lisbon" }, preview: "Lisbon", ms: 900, result: { json: { success: true }, images: [flightsPage("filled")], ok: true } },
  { name: "browser_click", args: { ref: "@e7" }, preview: "Search", ms: 1100,
    result: { json: { success: true, url: "https://www.google.com/travel/flights/search?q=YUL-LIS", title: "Montréal to Lisbon · Google Flights" }, images: [flightsPage("results")], ok: true } },
  { name: "browser_scroll", args: { direction: "down" }, ms: 600, result: { json: { success: true }, ok: true } },
];

export const CHROME_SPECS: Spec[] = [
  { name: "user_browser_tabs", args: { browser: "chrome" }, preview: "Your Chrome", ms: 500,
    result: { json: { browser: "Chrome on MacBook Pro", tabs: [{ tab: "41", url: "https://mail.google.com/", title: "Inbox (3)" }, { tab: "42", url: "https://bookshop.example/basket", title: "Your basket · Bookshop" }] }, ok: true } },
  { name: "user_browser_activate", args: { browser: "chrome", tab: "42" }, preview: "Bookshop", ms: 500, result: { json: { tab: "42" } } },
  { name: "user_browser_screenshot", args: { browser: "chrome", tab: "42" }, preview: "bookshop.example", ms: 900,
    result: { json: { tab: "42", url: "https://bookshop.example/basket", title: "Your basket · Bookshop" }, images: [checkoutPage()] } },
  { name: "user_browser_click", args: { browser: "chrome", tab: "42", x: 1020, y: 358 }, preview: "Check out", ms: 900,
    result: { json: { clicked: true, url: "https://bookshop.example/checkout", title: "Checkout · Bookshop" } } },
  { name: "user_browser_type", args: { browser: "chrome", tab: "42", x: 640, y: 300, text: "4242 4242 4242 4242" }, ms: 800, result: { json: { typed: true } } },
  { name: "user_browser_wait", args: { browser: "chrome", tab: "42", text: "Shipping address" }, ms: 700, result: { json: { found: true, waited_ms: 640 } } },
];

export const TERMINAL_SPECS: Spec[] = [
  { name: "nodes_list", args: {}, ms: 500, result: { json: { nodes: [{ name: "MacBook Pro", os: "macos", online: true }] } } },
  { name: "node_run", args: { node: "MacBook Pro", command: "df -h / && du -sh ~/Downloads" }, preview: "df -h / && du -sh ~/Downloads", ms: 1300,
    result: { json: { node: "MacBook Pro", ok: true, result: { exit_code: 0, stdout: "Filesystem      Size   Used  Avail Capacity  Mounted on\n/dev/disk3s1s1  926Gi  612Gi  287Gi    69%    /\n 38G\t/Users/alex/Downloads\n", stderr: "", duration_ms: 412, cwd: "/Users/alex" } }, ok: true } },
  { name: "web_search", args: { query: "best way to clean up mac downloads folder" }, preview: "clean up downloads", ms: 1000,
    result: { json: { success: true, data: { web: [
      { title: "Free up storage space on your Mac", url: "https://support.apple.com/en-us/102624", description: "Use Optimised Storage and find large files you no longer need." },
      { title: "How to find big files on macOS", url: "https://www.macworld.com/article/big-files", description: "Finder's search and a couple of Terminal commands find the biggest files fast." },
    ] } }, ok: true } },
  { name: "memory", args: { action: "add", content: "Downloads folder is usually large" }, ms: 400, result: { json: { ok: true } } },
];

const msg = (id: string, role: UiMessage["role"], content: string, tools: ToolCall[] = [], status: UiMessage["status"] = "done"): UiMessage =>
  ({ id, role, content, tools, status });

/** Three finished turns: flights (cloud browser), Chrome checkout (user browser), terminal + search. */
export function fixtureMessages(now = Date.UTC(2026, 9, 16, 14, 0, 0)): UiMessage[] {
  return [
    msg("u1", "user", "Book a flight to Lisbon next Friday, window seat"),
    msg("a1", "assistant", "I’ll check Google Flights for Montréal to Lisbon.\n\nAir Transat is the cheapest nonstop at **CA$548**.", calls("f", now - 600_000, FLIGHT_SPECS)),
    msg("u2", "user", "Check my chrome basket"),
    msg("a2", "assistant", "I opened checkout and stopped before paying.", calls("c", now - 300_000, CHROME_SPECS)),
    msg("u3", "user", "How much disk is on my mac"),
    msg("a3", "assistant", "Your Mac has **287 GB free** of 926 GB.", calls("t", now - 60_000, TERMINAL_SPECS)),
  ];
}

/** A live flight search `step` calls in (the last one running), for streaming previews. */
export function liveMessages(step: number, now = Date.now()): UiMessage[] {
  const n = Math.max(1, Math.min(step, FLIGHT_SPECS.length));
  const done = step > FLIGHT_SPECS.length;
  const t0 = now - FLIGHT_SPECS.slice(0, n).reduce((s, x) => s + x.ms + 180, 0);
  return [
    ...fixtureMessages(now).slice(2),
    msg("u9", "user", "Now find flights to Porto"),
    msg("a9", "assistant", "Looking now.", calls("l", t0, FLIGHT_SPECS.slice(0, n), done ? -1 : n - 1), done ? "done" : "streaming"),
  ];
}
