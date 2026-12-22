import { VIXI_COMPUTER_REPOSITORY_URL } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import {
  Bars,
  FeatureEnd,
  FeatureHero,
  FeatureSection,
  FeatureSteps,
  FeatureVideos,
  HairlineList,
  InstallSteps,
  Note,
  Topics,
} from "./feature";

const VIDEOS = [
  {
    file: "paint-starry-night",
    heading: "Painting Starry Night in native macOS Freeform",
    body: "Gemini Helium paints 20 strokes (crescent moon and halos, swirling sky currents, stars, cypress tree, rolling hills, church steeple, and cottages) in dark-mode Apple Freeform completely in the background, then visually inspects its canvas, switches to the Eraser to clean up a stray line, and returns to Pen.",
    note: "Uncut: 7.1 minutes of background painting at 3× speed, rendered with the Vixi red frame, dock pill, and gradient cursor.",
  },
  {
    file: "excel-budget",
    heading: "Building an Excel .xlsx budget with live formulas in LibreOffice Calc",
    body: "Gemini Helium populates all 30 cells (A1:E6) with 12 live Excel formulas (=B2+C2, =C2-B2, and =SUM totals), dismisses LibreOffice's hidden Excel format confirmation dialog, and saves the verified .xlsx workbook to disk (foreground: false on every call).",
    note: "Uncut: 2.6 minutes of background spreadsheet work at 2× speed; all 12 formulas and computed totals verified on disk.",
  },
];

const TASK_RESULTS = [
  {
    name: "Vixi Computer Use 1.0.0 (8 tools, 1,590 tokens)",
    score: "6 / 6 (100%)",
    focus: "0 steals",
    detail:
      "Passed Excel .xlsx (12/12 formulas), Freeform Paint, Scientific Calculator (16,952), TextEdit save, 3D Chess, and blocked typing into NSSecureTextField with a handoff.",
  },
  {
    name: "cua-driver 0.77.1 (mcp, 4 tools, 1,725 tokens)",
    score: "0 / 6 (0%)",
    focus: "0 steals",
    detail:
      "apps {} only lists windows visible on the active macOS Space, so all 6 background apps were unreachable while the user worked in a full-screen workspace.",
  },
  {
    name: "cua-driver 0.77.1 (--legacy-mcp, 63 tools, 33,778 tokens)",
    score: "0 / 6 in host",
    focus: "0 steals",
    detail:
      "63-tool schema overflowed the MCP host eager tool budget (dropping 27 core tools). When called directly, it blindly wrote all 14 password characters into NSSecureTextField.",
  },
];

const STEPS = [
  [
    "The agent batches",
    "It calls computer_act with up to 25 steps and look_after: true. Boundary validation rejects unknown actions, bad coordinates, or oversized batches before anything leaves stdio.",
  ],
  [
    "Policy & lease",
    "The local daemon refuses blocked apps (password managers, OS auth prompts, host apps), checks operation-bound consent, and acquires an exclusive per-window lease.",
  ],
  [
    "Password guard",
    "Typing requires a fresh observation. Any text-producing step targeting a secure field (directly, via focus, or after clicking one in the same batch) returns a human handoff.",
  ],
  [
    "Background input",
    "The non-activating overlay attaches strictly to the target window (never calling bring_to_front) while cua-driver delivers accessibility and window-scoped events in the background.",
  ],
  [
    "Redacted reply",
    "The updated outline and optional 1280 px JPEG come back in the same round trip. Tokens, JWTs, API keys, and private keys are masked and screen text is marked untrusted.",
  ],
] as const;

const TECHNOLOGY = [
  {
    heading: "Zero initial focus stealing",
    body: "Launching apps, reading accessibility trees, clicking, typing, invoking menus, and attaching the overlay all stay in the background. On macOS, vixi-overlay uses normal-level NonActivatingPanel windows ordered directly above the target CGWindowID so the red border stays behind your active window when the target is behind you.",
  },
  {
    heading: "Compact by default",
    body: 'Eight annotated MCP tools cost 1,590 tokens per request instead of raw cua-driver\'s 33,778 tokens. Window captures default to 1280 px JPEG (9.2× smaller than Retina PNG across three native apps), with query filtering and since: "latest" diff reads when accessibility suffices.',
  },
  {
    heading: "Gated foreground only when required",
    body: "If an Electron or LibreOffice window rejects background input, ForegroundGate serializes the burst, fails closed when idle state is unknown, waits for 1.5 s of user idle, retries only the unexecuted tail of the batch, and restores your frontmost app.",
  },
  {
    heading: "One daemon, many agents",
    body: "Each MCP client talks over a user-only 0600 Unix socket to one local daemon started with a sanitized environment (no API keys). Exclusive per-window leases let parallel agents drive separate windows without colliding.",
  },
];

const TOOL_LISTS = [
  { name: "Vixi Computer Use 1.0.0 (8 tools, 8/8 annotated)", value: 1590 },
  { name: "mac-use-mcp 1.1.1 (18 tools)", value: 2935 },
  { name: "cua-driver 0.77.1 --legacy-mcp (63 tools)", value: 33778 },
];
const MOST_TOKENS = Math.max(...TOOL_LISTS.map((row) => row.value));

const PROTECTS = [
  [
    "Password managers and OS prompts stay off-limits.",
    "1Password, Bitwarden, Keychain Access, Apple Passwords, SecurityAgent, polkit, and Vixi itself are permanently blocked and hidden from computer_list.",
  ],
  [
    "Password fields force a handoff.",
    "Typing requires a fresh observation and blocks type_text, set_value, printable press_key, and paste into secure fields, even across filtered reads or click-then-type batches.",
  ],
  [
    "Sensitive actions always ask, bound to the exact operation.",
    "Terminals, System Settings, Mail, Messages, clipboard reads/writes, force-quit, and full-screen capture always require single-use approval; approving a read never approves a write.",
  ],
  [
    "Secrets stay out of model context and daemon memory.",
    "Bearer tokens, Basic auth, JWTs, API keys, private keys, and secret query parameters are redacted from screen text, window titles, and clipboard reads. The daemon spawns with a stripped environment.",
  ],
  [
    "Verified driver & instant stop.",
    "fetch-driver checks hardcoded SHA-256 hashes and rejects archive path traversal. Pressing Stop on the overlay or cancelling an MCP request aborts in-flight calls and lifts any held pen.",
  ],
] as const;

function ComputerPageBody() {
  return (
    <>
      <FeatureHero
        title="Your agent, in your desktop apps"
        lead="Vixi Computer Use is an open-source MCP server, background daemon, and native macOS overlay. Claude Code, Codex, Cursor, and other agents can inspect and drive native apps per-window in the background while you keep using your computer."
        pose="idea"
        repo={VIXI_COMPUTER_REPOSITORY_URL}
        docsHref="/docs/vixi-computer"
        installHref="#install"
      />
      <FeatureVideos folder="vixi-computer" videos={VIDEOS} />

      <FeatureSection
        id="how"
        title="What happens when the agent acts"
        lead="Four pieces work together: a stdio MCP server, a single-user local daemon, a pinned OS driver (cua-driver), and a z-ordered native macOS overlay."
      >
        <FeatureSteps steps={STEPS} />
      </FeatureSection>

      <FeatureSection id="technology" tone="mist" title="The technology underneath">
        <Topics topics={TECHNOLOGY} />
      </FeatureSection>

      <FeatureSection
        id="tokens"
        align="left"
        title="6 / 6 head-to-head task score, 21× fewer tool tokens"
        lead="Measured head-to-head on an Apple Silicon MacBook Pro with Gemini Helium across 6 deterministically graded macOS tasks (Excel .xlsx formulas, Freeform painting, Scientific Calculator, TextEdit file save, 3D Chess, and a native NSSecureTextField password-guard test) while the user worked in a full-screen workspace."
      >
        <ul className="grid gap-4">
          {TASK_RESULTS.map((row, i) => (
            <li
              key={row.name}
              className={
                i === 0
                  ? "rounded-[24px] bg-paper p-6 ring-2 ring-[var(--iris)] sm:p-7"
                  : "rounded-[24px] bg-mist p-6 sm:p-7"
              }
            >
              <p className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <strong className="text-[17px] font-semibold text-ink">{row.name}</strong>
                <span className="text-[15px] font-semibold tabular-nums text-ink">
                  {row.score}, {row.focus}
                </span>
              </p>
              <p className="mt-2 text-[15.5px] leading-relaxed text-muted">{row.detail}</p>
            </li>
          ))}
        </ul>
        <Note className="!mb-10 !mt-16 !text-[17px]">
          Fixed per-request tool-list tokens (<code>o200k_base</code>) measured on Apple Silicon.
          Across Calculator, Clock, and 3D Chess, default 1280 px JPEGs also cut screenshot transfer
          from 2,061 KB to 225 KB (9.2× smaller), and <code>since: &quot;latest&quot;</code> diff
          reads cut AX text by 8.3×.
        </Note>
        <Bars rows={TOOL_LISTS} max={MOST_TOKENS} />
        <Note>
          Single-tool multiplexed servers (such as <code>computer-use-mcp</code> at 874 tokens) send
          smaller schemas by combining everything into one coordinate tool.{" "}
          <a href={`${VIXI_COMPUTER_REPOSITORY_URL}/blob/main/docs/COMPARISON.md`}>
            Full MacBook Pro benchmarks, caveats, and scripts
          </a>
          .
        </Note>
      </FeatureSection>

      <FeatureSection id="security" tone="ink" title="Hardened for a real desktop">
        <HairlineList rows={PROTECTS} />
        <Note className="mx-auto max-w-[980px]">
          <strong>What it cannot do:</strong> make a model immune to prompt injection inside an app
          you allow it to inspect, or redact secrets rendered as pixels in screenshots. Use{" "}
          <code>VIXI_COMPUTER_APPROVAL_MODE=ask</code> to approve every app on first use, and press
          Stop on the overlay whenever you want. Read{" "}
          <a href={`${VIXI_COMPUTER_REPOSITORY_URL}/blob/main/SECURITY.md`}>SECURITY.md</a> for the
          full threat model.
        </Note>
      </FeatureSection>

      <FeatureSection
        id="install"
        align="left"
        title="Install it"
        lead="Requires Node.js 22+ and macOS 13+ (or Linux / Windows). On macOS, Xcode Command Line Tools build the universal native overlay."
      >
        <InstallSteps
          steps={[
            {
              id: "build",
              text: "Clone, build, and fetch the SHA-256 verified driver.",
              code: "git clone https://github.com/AradHajari/vixi-computer.git\ncd vixi-computer\nnpm ci\nnpm run build:all\nnode dist/cli.mjs fetch-driver",
            },
            {
              id: "permissions",
              text: (
                <>
                  On macOS, enable <strong>Vixi Computer Use</strong> in System Settings → Privacy
                  &amp; Security → Accessibility and Screen &amp; System Audio Recording.
                </>
              ),
            },
            {
              id: "server",
              text: "Register the MCP server with your coding agent (for Claude Code):",
              code: 'claude mcp add --scope user vixi-computer -- node "$PWD/dist/cli.mjs" mcp',
            },
            { id: "try", text: "Ask your agent to operate any native app in the background." },
          ]}
        />
        <Note className="!mt-10">
          Codex, Cursor, and T3 Code setup are in the{" "}
          <a href={`${VIXI_COMPUTER_REPOSITORY_URL}#quick-start`}>README</a>, and the internals are
          documented in{" "}
          <a href={`${VIXI_COMPUTER_REPOSITORY_URL}/blob/main/docs/ARCHITECTURE.md`}>
            the architecture guide
          </a>
          . Vixi Computer Use is MIT-licensed.
        </Note>
      </FeatureSection>
      <FeatureEnd current="computer" />
    </>
  );
}

export const ComputerPage = withPageI18n(ComputerPageBody);
