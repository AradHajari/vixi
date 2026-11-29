// Live card fixtures (vixi-ui/1): the acceptance scenarios as specs, for tests, the mock agent (packages/mock-api
// scenarios: "live cards" / "merge feature") and screenshots. Pure data; every spec passes validateCard (logic.test.ts).
import type { UiCard, UiHunk } from "@hermes/protocol";

const HUNKS: UiHunk[] = [
  {
    id: "h1",
    before: ["export async function login(email: string, password: string) {", "  const user = await db.users.find(email);"],
    ours: ["  if (!user) throw new AuthError(\"unknown user\");", "  await rateLimit(email);"],
    theirs: ["  if (!user) return { ok: false, reason: \"not_found\" };"],
    after: ["  return verify(user, password);", "}"],
  },
  {
    id: "h2",
    before: ["export function logout(session: Session) {"],
    ours: ["  session.destroy();", "  audit(\"logout\", session.userId);"],
    theirs: ["  sessions.revoke(session.id);"],
    after: ["}"],
  },
];

export type MergeStage = "conflict" | "resolving" | "resolved" | "merging" | "merged";

/** The flagship: a merge with conflicts, moving conflict → resolving → resolved → merging → merged in place. */
export function mergeCard(stage: MergeStage = "conflict"): UiCard {
  const resolved = stage === "resolved" || stage === "merging" || stage === "merged";
  const tone = stage === "conflict" ? "warning" : stage === "merged" ? "success" : stage === "resolved" ? "neutral" : "working";
  const state = { conflict: "Conflict", resolving: "Resolving", resolved: "Resolved", merging: "Merging", merged: "Merged" }[stage];
  const hunks = (hs: UiHunk[]): UiHunk[] => (resolved ? hs.map((h, i) => ({ ...h, choice: i === 0 ? "both" : "theirs" })) : hs);
  return {
    schema: "vixi-ui/1",
    title: "Merge feature/auth into main",
    subtitle: "~/demo",
    glyph: "github",
    state,
    tone,
    summary: stage === "merged" ? "Merged feature/auth into main (2 files resolved)." : `Merging feature/auth into main: 2 files conflict (${state.toLowerCase()}).`,
    body: [
      {
        type: "commit_graph", id: "graph",
        branches: [{ name: "main" }, { name: "feature/auth" }],
        commits: [
          { id: "a1f3c2e", branch: 0, message: "Initial login flow" },
          { id: "b7d9e01", branch: 1, message: "Return errors instead of throwing", parents: ["a1f3c2e"] },
          { id: "c22a9f4", branch: 0, message: "Rate-limit logins", parents: ["a1f3c2e"] },
          { id: "d0e81b3", branch: 1, message: "Revoke sessions server-side", parents: ["b7d9e01"] },
          { id: "e5c7a10", branch: 0, message: "Audit logouts", parents: ["c22a9f4"] },
          { id: stage === "merged" ? "f9b2d44" : "merge", branch: 0, message: "Merge feature/auth into main", parents: ["e5c7a10", "d0e81b3"], pending: stage !== "merged" },
        ],
      },
      { type: "text", id: "why", md: stage === "merged" ? "Merged. Both branches' changes are in `main`." : "Both branches changed the login and logout code. Open a file to choose what to keep." },
      { type: "diff", id: "auth", file: "src/auth.ts", language: "ts", ours_label: "main", theirs_label: "feature/auth", hunks: hunks(HUNKS), resolved },
      {
        type: "diff", id: "session", file: "src/session.ts", language: "ts", ours_label: "main", theirs_label: "feature/auth", resolved,
        hunks: hunks([{ id: "s1", ours: ["const TTL = 60 * 60;"], theirs: ["const TTL = 15 * 60; // shorter sessions"] }]),
      },
    ],
    actions: stage === "conflict" || stage === "resolving"
      ? [{ id: "resolve", label: "Resolve", style: "primary" }, { id: "abort", label: "Abort merge", style: "secondary" }]
      : stage === "resolved"
        ? [{ id: "merge", label: "Merge", style: "primary", hold: true, consent: "Merge feature/auth into main in ~/demo" }, { id: "abort", label: "Abort merge", style: "secondary" }]
        : undefined,
    done: stage === "merged",
  };
}

/** Choose: three laptops side by side, one recommended. */
export const compareCard: UiCard = {
  schema: "vixi-ui/1",
  title: "Laptops for video editing",
  subtitle: "Under $1,500",
  glyph: "laptop",
  summary: "3 laptops under $1,500 for video editing: MacBook Air M4 (recommended), ASUS ProArt P16, Dell XPS 14.",
  body: [
    {
      type: "compare", id: "pick", action: "choose",
      options: [
        { id: "mba", title: "MacBook Air 15\" M4", subtitle: "16 GB · 512 GB", price: "$1,399", recommended: true, points: ["Smooth 4K timelines in Final Cut", "18 h battery", "Silent (no fan)"] },
        { id: "proart", title: "ASUS ProArt P16", subtitle: "RTX 4060 · 32 GB", price: "$1,499", points: ["Best for Premiere and DaVinci", "4K OLED screen", "Heavier: 1.9 kg"] },
        { id: "xps", title: "Dell XPS 14", subtitle: "Core Ultra 7 · 16 GB", price: "$1,299", points: ["Lightest Windows option", "Good for 1080p edits", "Average battery"] },
      ],
    },
  ],
  actions: [{ id: "more", label: "Show more options", style: "secondary" }, { id: "choose", label: "Choose", style: "secondary" }],
};

/** Fill in: a weekly rent reminder. */
export const formCard: UiCard = {
  schema: "vixi-ui/1",
  title: "Weekly rent reminder",
  glyph: "clock",
  summary: "Set up a weekly reminder to pay rent: pick the day, time and a note.",
  body: [
    {
      type: "form", id: "reminder",
      fields: [
        { id: "day", label: "Day", kind: "select", required: true, value: "mon", options: [
          { id: "mon", label: "Monday" }, { id: "tue", label: "Tuesday" }, { id: "wed", label: "Wednesday" }, { id: "thu", label: "Thursday" },
          { id: "fri", label: "Friday" }, { id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" },
        ] },
        { id: "time", label: "Time", kind: "time", required: true, value: "09:00" },
        { id: "amount", label: "Amount", kind: "number", min: 0, max: 100000, placeholder: "1800", help: "Optional, shown in the reminder" },
        { id: "note", label: "Note", kind: "text", maxLength: 120, placeholder: "Pay rent to Dana (e-transfer)" },
        { id: "push", label: "Notify my phone", kind: "toggle", value: true },
      ],
    },
  ],
  actions: [{ id: "create", label: "Create reminder", style: "primary" }, { id: "cancel", label: "Not now", style: "secondary" }],
};

/** Confirm before acting: a drafted email, hold to send. */
export const draftEmailCard: UiCard = {
  schema: "vixi-ui/1",
  title: "Email to Dana",
  subtitle: "Draft",
  glyph: "mail",
  state: "Draft",
  tone: "neutral",
  summary: "Draft to Dana: \"Running about 15 minutes late, sorry! See you at 6:15.\" Hold Send to send it.",
  body: [
    { type: "keyvalue", id: "head", items: [{ k: "To", v: "dana@example.com" }, { k: "Subject", v: "Running late" }] },
    { type: "form", id: "draft", fields: [{ id: "body", label: "Message", kind: "longtext", required: true, maxLength: 2000, value: "Hi Dana,\n\nRunning about 15 minutes late, sorry! See you at 6:15.\n\nAlex" }] },
  ],
  actions: [
    { id: "send", label: "Send", style: "primary", hold: true, consent: "Send this email to dana@example.com" },
    { id: "discard", label: "Discard", style: "secondary" },
  ],
};

/** Progress: organizing Downloads by type, updated live through ui_update. */
export function progressCard(done = 2): UiCard {
  const steps = ["Scan ~/Downloads (412 files)", "Group by type", "Move 188 images to Pictures", "Move 96 documents to Documents", "Move 41 installers to Installers"];
  const finished = done >= steps.length;
  return {
    schema: "vixi-ui/1",
    title: "Organizing Downloads",
    glyph: "download",
    state: finished ? "Done" : "Working",
    tone: finished ? "success" : "working",
    summary: finished ? "Organized 412 files in Downloads by type." : `Organizing Downloads: step ${done + 1} of ${steps.length}.`,
    body: [
      { type: "progress", id: "steps", steps: steps.map((label, i) => ({ id: `s${i}`, label, status: i < done ? "done" : i === done ? "running" : "pending" })) },
      ...(finished ? [{ type: "table" as const, id: "moved", columns: ["Type", "Files", "Moved to"], rows: [["Images", "188", "~/Pictures"], ["Documents", "96", "~/Documents"], ["Installers", "41", "~/Installers"], ["Archives", "52", "~/Downloads/Archives"], ["Video", "23", "~/Movies"], ["Other", "12", "kept"]] }] : []),
    ],
    ...(finished ? { done: true } : { actions: [{ id: "stop", label: "Stop", style: "secondary" as const }] }),
  };
}

const PIC = (seed: string, w = 640, h = 480) => `https://picsum.photos/seed/${seed}/${w}/${h}`;

/** A trip plan: tabs per day, a photo carousel, a note, the travellers, a link. */
export function tripCard(stage: "plan" | "booked" = "plan"): UiCard {
  const booked = stage === "booked";
  return {
    schema: "vixi-ui/1",
    title: "Weekend in Lisbon",
    subtitle: "Fri 14 to Sun 16 March · 2 people",
    glyph: "globe",
    state: booked ? "Booked" : "Plan",
    tone: booked ? "success" : "neutral",
    summary: booked ? "Lisbon weekend booked: Fri 14 to Sun 16 March, Hotel Alfama, 2 people." : "A 3-day Lisbon plan for two: Alfama and Belém, staying at Hotel Alfama. Book it or change the dates.",
    body: [
      { type: "gallery", id: "photos", layout: "carousel", items: [
        { src: PIC("lisbon-tram"), alt: "A yellow tram climbing a narrow street", caption: "Tram 28 through Alfama" },
        { src: PIC("lisbon-belem"), alt: "A stone tower by the river", caption: "Belém Tower" },
        { src: PIC("lisbon-view"), alt: "Rooftops at sunset", caption: "Miradouro da Graça" },
        { src: PIC("lisbon-nata"), alt: "Custard tarts on a plate", caption: "Pastéis de Belém" },
      ] },
      { type: "tabs", id: "days", tabs: [
        { id: "fri", label: "Friday", children: [{ type: "timeline", items: [
          { time: "14:10", title: "Land at Lisbon airport", detail: "TP 1351 from Toronto, metro to Baixa (25 min)" },
          { time: "16:00", title: "Check in at Hotel Alfama" },
          { time: "19:30", title: "Dinner at Taberna da Rua das Flores", detail: "Table for 2, booked under Alex" },
        ] }] },
        { id: "sat", label: "Saturday", children: [{ type: "timeline", items: [
          { time: "09:30", title: "Tram 28 to Graça", detail: "Go early to get a seat" },
          { time: "12:00", title: "Belém: tower, monastery, pastries" },
          { time: "20:00", title: "Fado at Mesa de Frades" },
        ] }] },
        { id: "sun", label: "Sunday", children: [{ type: "timeline", items: [
          { time: "10:00", title: "LX Factory market" },
          { time: "15:45", title: "Flight home", detail: "TP 1352, leave the hotel by 13:15" },
        ] }] },
      ] },
      { type: "callout", id: "weather", tone: "info", title: "Light rain on Saturday morning", md: "17 °C and showers until about 11:00. The Belém visit is indoors for the first hour." },
      { type: "section", title: "Travelling", children: [
        { type: "avatar_list", items: [{ name: "Alex Rivera", detail: "Seat 14A · carry-on", status: "online" }, { name: "Dana Whitfield", detail: "Seat 14B · 1 checked bag", status: "away" }] },
      ] },
      { type: "link", id: "hotel", url: "https://www.example.com/hotel-alfama", title: "Hotel Alfama, river view double", description: "2 nights · free cancellation until 12 March", image: PIC("lisbon-hotel", 200, 200) },
    ],
    ...(booked ? { done: true } : { actions: [{ id: "trip_dates", label: "Change dates", style: "secondary" as const }, { id: "trip_book", label: "Book this trip", style: "primary" as const }] }),
  };
}

/** An order confirmation: details, price breakdown, delivery progress, a destructive action. */
export function orderCard(stage: "confirmed" | "cancelled" = "confirmed"): UiCard {
  const cancelled = stage === "cancelled";
  return {
    schema: "vixi-ui/1",
    title: "Order from Nordic Home",
    subtitle: "Order #NH-20418",
    glyph: "card",
    state: cancelled ? "Cancelled" : "Confirmed",
    tone: cancelled ? "danger" : "success",
    summary: cancelled ? "Order #NH-20418 cancelled; $184.60 goes back to your Visa in 3 to 5 days." : "Order #NH-20418 confirmed: 2 items, $184.60, arriving Thursday.",
    body: [
      { type: "keyvalue", id: "ship", items: [{ k: "Deliver to", v: "48 Harbour St, Toronto" }, { k: "Arrives", v: cancelled ? "Not shipping" : "Thursday 20 March" }, { k: "Paid with", v: "Visa ending 4242" }] },
      { type: "price_breakdown", id: "price", items: [
        { label: "Oak desk lamp", detail: "Warm white, dimmable", amount: "$89.00" },
        { label: "Wool throw, grey", detail: "130 × 180 cm", amount: "$68.00" },
        { label: "Shipping", amount: "$8.00" },
        { label: "Tax (HST 13%)", amount: "$19.60" },
      ], total: { label: cancelled ? "Refund" : "Total", amount: "$184.60" }, note: cancelled ? undefined : "Free returns for 30 days." },
      ...(cancelled ? [] : [
        { type: "progress" as const, id: "delivery", steps: [
          { id: "d1", label: "Order placed", status: "done" as const },
          { id: "d2", label: "Packing at the warehouse", status: "running" as const, detail: "Usually takes a day" },
          { id: "d3", label: "On its way", status: "pending" as const },
          { id: "d4", label: "Delivered", status: "pending" as const },
        ] },
        { type: "callout" as const, id: "note", tone: "warning" as const, md: "You can cancel for free until it ships." },
      ]),
    ],
    ...(cancelled ? { done: true } : { actions: [
      { id: "order_cancel", label: "Cancel order", style: "destructive" as const, hold: true, consent: "Cancel order #NH-20418 and refund $184.60" },
      { id: "order_track", label: "Track delivery", style: "secondary" as const },
    ] }),
  };
}

/** A dashboard: stats, a chart, meters in columns, tabs with a table and a tile grid. */
export function dashboardCard(fresh = false): UiCard {
  return {
    schema: "vixi-ui/1",
    title: "Shop analytics",
    subtitle: fresh ? "Last 7 days · updated just now" : "Last 7 days",
    glyph: "list",
    summary: fresh ? "Last 7 days: $13,120 revenue (+14%), 326 orders, 3.4% conversion." : "Last 7 days: $12,480 revenue (+8%), 312 orders, 3.1% conversion.",
    body: [
      { type: "stat", id: "kpis", items: [
        { id: "k_rev", label: "Revenue", value: fresh ? "$13,120" : "$12,480", delta: fresh ? "+14%" : "+8%", tone: "success" },
        { id: "k_ord", label: "Orders", value: fresh ? "326" : "312", delta: fresh ? "+18" : "+4", tone: "success" },
        { id: "k_conv", label: "Conversion", value: fresh ? "3.4%" : "3.1%", delta: fresh ? "+0.1 pt" : "-0.2 pt", tone: fresh ? "success" : "danger" },
        { id: "k_aov", label: "Average order", value: "$40.20", delta: "0%", tone: "neutral" },
      ] },
      { type: "graph", id: "trend", graph: { type: "line", title: "Revenue per day", labels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], series: [{ name: "Revenue", values: [1480, 1620, 1510, 1790, 1930, 2210, fresh ? 2580 : 1940] }] } },
      { type: "columns", id: "goals", columns: [
        { children: [{ type: "meter", id: "m_goal", label: "Monthly goal", value: fresh ? 68 : 62, display: fresh ? "$34,000 of $50,000" : "$31,000 of $50,000" }] },
        { children: [{ type: "meter", id: "m_stock", label: "Stock left", value: 18, tone: "warning", display: "18% · reorder soon" }] },
      ] },
      { type: "tabs", id: "views", tabs: [
        { id: "channels", label: "Channels", children: [{ type: "table", columns: ["Channel", "Visits", "Orders"], rows: [["Search", "4,210", "142"], ["Instagram", "2,980", "91"], ["Email", "1,140", "58"], ["Direct", "870", "21"]] }] },
        { id: "products", label: "Top products", children: [{ type: "grid", items: [
          { icon: "home", title: "Oak desk lamp", value: "86 sold", detail: "$7,654" },
          { icon: "image", title: "Linen print, A3", value: "61 sold", detail: "$1,830" },
          { icon: "sparkle", title: "Wool throw", value: "44 sold", detail: "$2,992" },
          { icon: "clock", title: "Wall clock", value: "31 sold", detail: "$1,519" },
        ] }] },
        { id: "health", label: "Health", children: [
          { type: "meter", label: "Uptime", value: 99.8, display: "99.8%", tone: "success", shape: "ring" },
          { type: "callout", tone: "success", md: "Checkout has had no errors this week." },
        ] },
      ] },
    ],
    actions: [{ id: "dash_refresh", label: "Refresh", style: "secondary" }],
  };
}

/** Pick a time: proposed slots grouped by day, the people invited, how long. */
export function meetingCard(booked?: string): UiCard {
  const slots = [
    { id: "tue-1030", day: "Tue 18 Mar", time: "10:30" }, { id: "tue-1400", day: "Tue 18 Mar", time: "14:00" }, { id: "tue-1630", day: "Tue 18 Mar", time: "16:30" },
    { id: "wed-0900", day: "Wed 19 Mar", time: "09:00" }, { id: "wed-1300", day: "Wed 19 Mar", time: "13:00", detail: "Sam is tentative" },
    { id: "thu-1100", day: "Thu 20 Mar", time: "11:00" }, { id: "thu-1530", day: "Thu 20 Mar", time: "15:30" },
  ];
  const hit = slots.find((x) => x.id === booked);
  return {
    schema: "vixi-ui/1",
    title: "Design review",
    subtitle: "With Dana, Sam and Priya",
    glyph: "calendar",
    state: hit ? "Booked" : undefined,
    tone: hit ? "success" : undefined,
    summary: hit ? `Design review booked for ${hit.day} at ${hit.time}; invites sent to 3 people.` : "Everyone is free at 7 times this week. Pick one and I’ll send the invite.",
    body: [
      { type: "calendar_slots", id: "slot", label: "Times that work for everyone", slots, ...(hit ? { value: hit.id } : {}) },
      { type: "form", id: "opts", fields: [
        { id: "length", label: "Length", kind: "segmented", value: "30", options: [{ id: "15", label: "15 min" }, { id: "30", label: "30 min" }, { id: "60", label: "1 hour" }] },
        { id: "video", label: "Add a video link", kind: "toggle", value: true },
      ] },
      { type: "avatar_list", id: "people", items: [
        { name: "Dana Whitfield", detail: "Design lead", status: "online" },
        { name: "Sam Okafor", detail: "Engineering", status: "busy" },
        { name: "Priya Raman", detail: "Product", status: "offline" },
      ] },
    ],
    ...(hit ? { done: true } : { actions: [{ id: "meet_later", label: "Not now", style: "secondary" as const }, { id: "meet_book", label: "Send invite", style: "primary" as const }] }),
  };
}

/** A feedback form: rating, slider, segmented, chips, stepper, a note. */
export function feedbackCard(sent = false): UiCard {
  return {
    schema: "vixi-ui/1",
    title: "How was your stay?",
    subtitle: "Hotel Alfama · 2 nights",
    glyph: "chat",
    state: sent ? "Sent" : undefined,
    tone: sent ? "success" : undefined,
    summary: sent ? "Thanks: your feedback went to Hotel Alfama." : "A short feedback form for Hotel Alfama: rating, what stood out and a note.",
    body: [
      { type: "form", id: "fb", fields: [
        { id: "stars", label: "Overall", kind: "rating", required: true },
        { id: "clean", label: "Cleanliness", kind: "slider", min: 0, max: 10, step: 1, value: 8 },
        { id: "again", label: "Would you stay again?", kind: "segmented", required: true, options: [{ id: "yes", label: "Yes" }, { id: "maybe", label: "Maybe" }, { id: "no", label: "No" }] },
        { id: "liked", label: "What stood out", kind: "multiselect", options: [{ id: "view", label: "The view" }, { id: "breakfast", label: "Breakfast" }, { id: "staff", label: "Staff" }, { id: "quiet", label: "Quiet room" }, { id: "location", label: "Location" }] },
        { id: "guests", label: "Guests", kind: "stepper", min: 1, max: 6, value: 2 },
        { id: "note", label: "Anything else", kind: "longtext", maxLength: 600, placeholder: "Optional" },
      ] },
    ],
    ...(sent ? { done: true } : { actions: [{ id: "fb_skip", label: "Skip", style: "secondary" as const }, { id: "fb_send", label: "Send feedback", style: "primary" as const }] }),
  };
}

/** A how-to: what you need (tick list), numbered steps with a picture, a command, help when it goes wrong. */
export function guideCard(finished = false): UiCard {
  return {
    schema: "vixi-ui/1",
    title: "Set up the office printer",
    subtitle: "About 5 minutes",
    glyph: "wrench",
    state: finished ? "Done" : undefined,
    tone: finished ? "success" : undefined,
    summary: finished ? "Printer set up: the test page printed." : "Four steps to add the office printer on your Mac, with the one command you need.",
    body: [
      { type: "checklist", id: "need", label: "Before you start", value: ["wifi"], items: [
        { id: "wifi", label: "You’re on the Office Wi-Fi" }, { id: "power", label: "The printer is on", detail: "The front light is steady, not blinking" }, { id: "paper", label: "There is paper in tray 1" },
      ] },
      { type: "steps_guide", id: "steps", steps: [
        { title: "Open Printers & Scanners", detail: "System Settings, then Printers & Scanners.", image: PIC("printer-settings", 480, 300) },
        { title: "Add the printer", detail: "Press Add Printer and pick “Office HP 4200” from the list." },
        { title: "Install the driver", detail: "If the list is empty, run the command below in Terminal and try again." },
        { title: "Print a test page" },
      ] },
      { type: "code", id: "cmd", language: "bash", title: "Terminal", code: "lpadmin -p Office-HP-4200 -E \\\n  -v ipp://10.0.4.20/ipp/print \\\n  -m everywhere" },
      { type: "accordion", id: "help", items: [
        { id: "h1", title: "The printer is not in the list", children: [{ type: "text", md: "Check that the Mac and the printer are on the **same** network, then press the Wi-Fi button on the printer for 3 seconds." }] },
        { id: "h2", title: "It prints blank pages", children: [{ type: "list", items: ["Remove and shake the toner", "Run “Clean heads” from the printer menu", "Print the test page again"], ordered: true }] },
      ] },
      { type: "quote", id: "tip", text: "If it asks for a password, it’s the one on the sticker under the scanner lid.", by: "Maya, office manager" },
    ],
    ...(finished ? { done: true } : { actions: [{ id: "guide_help", label: "It didn’t work", style: "secondary" as const }, { id: "guide_done", label: "It printed", style: "primary" as const }] }),
  };
}

/** Media: a photo grid, a video, a voice note. */
export const mediaCard: UiCard = {
  schema: "vixi-ui/1",
  title: "Photos from the offsite",
  subtitle: "6 photos, 1 video, 1 voice note",
  glyph: "image",
  summary: "6 photos, a short video and Maya’s voice note from the Muskoka offsite.",
  body: [
    { type: "gallery", id: "grid", items: [
      { src: PIC("offsite-lake"), alt: "A lake at sunrise", caption: "Morning swim" }, { src: PIC("offsite-team"), alt: "People around a table", caption: "Planning day" },
      { src: PIC("offsite-fire"), alt: "A campfire at night", caption: "Last night" }, { src: PIC("offsite-canoe"), alt: "Canoes on a dock" },
      { src: PIC("offsite-cabin"), alt: "A wooden cabin" }, { src: PIC("offsite-trail"), alt: "A forest trail" },
    ] },
    { type: "media", id: "clip", kind: "video", title: "The canoe race", src: "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4", poster: PIC("offsite-video", 960, 540) },
    { type: "media", id: "voice", kind: "audio", title: "Maya’s voice note", src: "https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3" },
    { type: "link", id: "album", url: "https://photos.example.com/albums/offsite-2026", title: "Full album: Muskoka offsite", description: "48 photos shared with the team" },
  ],
  actions: [{ id: "media_share", label: "Share album", style: "secondary" }],
};

/** Everything, for a gallery / screenshot run. */
export function allFixtures(): { name: string; spec: UiCard }[] {
  return [
    { name: "merge-conflict", spec: mergeCard("conflict") },
    { name: "merge-resolved", spec: mergeCard("resolved") },
    { name: "merge-merged", spec: mergeCard("merged") },
    { name: "compare", spec: compareCard },
    { name: "form", spec: formCard },
    { name: "draft-email", spec: draftEmailCard },
    { name: "progress", spec: progressCard(2) },
    { name: "progress-done", spec: progressCard(5) },
    { name: "trip", spec: tripCard() },
    { name: "trip-booked", spec: tripCard("booked") },
    { name: "order", spec: orderCard() },
    { name: "order-cancelled", spec: orderCard("cancelled") },
    { name: "dashboard", spec: dashboardCard() },
    { name: "meeting", spec: meetingCard() },
    { name: "meeting-booked", spec: meetingCard("tue-1400") },
    { name: "feedback", spec: feedbackCard() },
    { name: "guide", spec: guideCard() },
    { name: "media", spec: mediaCard },
  ];
}

/** A ui_show tool call as the thread holds it (args + the server's result), for tests and the gallery. */
export function showCall(id: string, cardId: string, spec: UiCard, version = 1) {
  return {
    id, name: "ui_show", args: { spec } as Record<string, unknown>, preview: null, status: "done" as const, startedAt: null, endedAt: null, textOffset: 0,
    result: { json: { ok: true, card_id: cardId, version, spec } },
  };
}
