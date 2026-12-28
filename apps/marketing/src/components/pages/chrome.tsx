import { Fragment } from "react";

import agents from "../../data/vixi-chrome-agents.json";
import bench from "../../data/vixi-chrome-bench.json";
import { VIXI_CHROME_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { Reveal } from "../marketing";
import { FeatureEnd, FeatureHero, InstallSteps } from "./feature";
import { Checks, InfoCard } from "./parts";
import {
  Code,
  Dim,
  type Film,
  Films,
  HardPart,
  Lanes,
  Layers,
  number,
  Others,
  Outlines,
  Part,
  summaryRow,
  SummaryTable,
  Text,
  Threats,
} from "./tool-page";

const source = (path: string) => `${repo}/blob/main/${path}`;
const seconds = (ms: number) => (ms / 1000).toFixed(1);

const VIXI = "vixi-chrome";
const PLAYWRIGHT = "@playwright/mcp@0.0.88";
const DEVTOOLS = "chrome-devtools-mcp@1.17.0";
const servers = [VIXI, PLAYWRIGHT, DEVTOOLS] as const;
const names = {
  [VIXI]: "Vixi for Chrome",
  [PLAYWRIGHT]: "Playwright MCP",
  [DEVTOOLS]: "Chrome DevTools MCP",
};

const total = (server: string) => bench.totals.find((t) => t.server === server)!;
const taskCount = bench.rows.length / servers.length;
const pageTokens = (server: string) =>
  bench.pages
    .filter((p) => p.tool === server)
    .reduce((sum, p) => sum + (p.fullTokens ?? p.tokens), 0);

const summary = [
  {
    label: `Tasks finished, of ${taskCount}`,
    value: (s: string) => total(s).tasksDone,
    show: number,
    more: true,
  },
  { label: "Calls the model has to make", value: (s: string) => total(s).calls, show: number },
  {
    label: "Time spent in the tools",
    value: (s: string) => total(s).ms,
    show: (n: number) => `${seconds(n)} s`,
  },
  {
    label: "Tokens in those calls and their results",
    value: (s: string) => total(s).tokens,
    show: number,
  },
  {
    label: "Tokens the model reads along the way",
    value: (s: string) => total(s).contextRead,
    show: number,
  },
  { label: "Tokens to read five public pages in full", value: pageTokens, show: number },
].map((row) => summaryRow(servers, row));

const byAgent = (server: string) => agents.find((a) => a.server === server)!;
const agentSummary = [
  {
    label: `Jobs done, of ${byAgent(VIXI).jobs}`,
    value: (s: string) => byAgent(s).done,
    show: number,
    more: true,
  },
  {
    label: "Time for one job",
    value: (s: string) => byAgent(s).one.seconds,
    show: (n: number) => `${n} s`,
  },
  {
    label: "Time for all eight in one go",
    value: (s: string) => byAgent(s).all.seconds,
    show: (n: number) => `${n} s`,
  },
  { label: "Calls for all eight", value: (s: string) => byAgent(s).all.calls, show: number },
  {
    label: "Tokens for all eight",
    value: (s: string) => byAgent(s).all.tokens,
    show: number,
  },
  {
    label: "API cost of all eight",
    value: (s: string) => byAgent(s).all.usd,
    show: (n: number) => `$${n.toFixed(2)}`,
  },
].map((row) => summaryRow(servers, row));

const tasks = [...new Set(bench.rows.map((r) => r.task))].map((task) => ({
  task,
  cells: servers.map((s) => bench.rows.find((r) => r.task === task && r.server === s)!),
}));
type Cells = (typeof tasks)[number]["cells"];
const least = (cells: Cells, what: "calls" | "tokens" | "ms") =>
  Math.min(...cells.map((cell) => cell[what]));
const taskFor = (start: string, server: string) =>
  bench.rows.find((r) => r.task.startsWith(start) && r.server === server)!;

const demos: Film[] = [
  {
    file: "sheets",
    version: "1.2.3",
    label: "Five cities, one spreadsheet, done by Gemini Helium",
    heading: "Five cities, one spreadsheet",
    body: "Gemini Helium reads population and area from five Wikipedia tabs, fills in a Google Sheet, adds formulas, sorts and formats it, and makes a chart. The grid is one canvas with no elements in it, so there the model works from screenshots and coordinates.",
    note: "Done by Gemini Helium. The video plays at original speed.",
    facts: [
      ["35", "tool calls"],
      ["119", "steps, in 16 batches"],
      ["$0.41", "for 1.58M tokens"],
    ],
  },
  {
    file: "cpu6502",
    version: "4",
    av1: true,
    label: "A CPU, rebuilt from its silicon, done by Claude Sonnet 5.6",
    heading: "A CPU, rebuilt from its silicon",
    body: "Five Claude Sonnet 5.6 agents work out how the 6502, the CPU of the Apple II, is built from the 3,510 transistors of the real chip. They rebuild it in a logic simulator and run a program on it. In all 35,924 test cycles it does the same as a simulation of the chip.",
    note: "Time-lapse of 2 hours. 2 h 24 min from the request to the published demo. No interrupts or undocumented instructions. Transistor data: Greg James and the Visual 6502 project.",
    facts: [
      ["2 hours", "to build the CPU"],
      ["10,180", "steps, in 1,472 tool calls"],
      ["$50.65", "for 204.6M tokens"],
    ],
  },
  {
    file: "starry-night",
    version: "1.2.3",
    label: "The Starry Night, by mouse, done by Gemini Helium",
    heading: "The Starry Night, by mouse",
    body: "Gemini Helium looks at Van Gogh's painting and paints it in a browser copy of MS Paint. It wrote small programs that work out the brush strokes, sent them in nine batches, and looked at the canvas after each one.",
    note: "Done by Gemini Helium. The video plays at original speed.",
    facts: [
      ["1,031", "strokes"],
      ["9", "batches"],
      ["$1.07", "for 2.86M tokens"],
    ],
  },
];

const live: Film = {
  file: "live",
  version: "1.5.0",
  width: 1920,
  height: 1080,
  label: "The live preview in T3 Code, with work done by Claude Sonnet 5.6",
  heading: "Not a replay. The same tab.",
  body: "The agent compares three bakeries, orders a cake and stops at the payment. The user pays in the real tab, presses Continue, and the agent goes on.",
  note: "Real work by Claude Sonnet 5.6 in T3 Code, with some scenes at up to 1.3× speed. The bakeries were made for this demo.",
  facts: [
    ["41 ms", "from the tab to the chat, median on one Mac"],
    ["1 card", "for all tabs of a reply"],
    ["0", "pictures while you have the tab"],
  ],
};

const setup: Film = {
  file: "setup",
  version: "1.5.0",
  width: 1920,
  height: 1080,
  label: "Setting up Vixi for Chrome in T3 Code",
  heading: "Set up once, in four steps",
  body: "Load the extension, add the server, say “Connect my browser”, and press Connect. After that the browser connects by itself. The film shows T3 Code and starts with the extension built, which is step 1 below.",
};

const liveRules = [
  [
    "What you see is the tab.",
    "The pictures are the ones Chrome draws, with Vixi's border, cursor and bar in them. They are light while things move, and sharp once the page is still.",
  ],
  [
    "Private is private.",
    "Take over, or open a page Vixi may not read, and the picture goes from the chat. It returns once Vixi goes on.",
  ],
  [
    "On all your devices.",
    "Everybody who has the chat open can watch, on two computers at once too. The pictures go the way the chat does, and Vixi stores none of them.",
  ],
] as const;

const layers = [
  {
    name: "Your agents",
    file: "Claude Code, Codex, Gemini CLI, Cursor, any MCP client",
    does: "Each one starts its own copy of the server, as MCP clients do.",
    why: "Nothing here is specific to a model or a vendor. The tools are plain JSON schemas over standard MCP.",
    link: "MCP: JSON-RPC over stdin and stdout",
  },
  {
    name: "cli.mjs, one per session",
    file: "src/mcp/mcp.ts, upload.ts",
    does: "Speaks MCP, checks every argument against the tool's schema, and reads the files the agent wants to upload.",
    why: "It runs with that agent's folder and permissions, so it is the only part that opens files. It ends with the session, so it must not own anything others need.",
    link: "HTTP on 127.0.0.1, with a secret from a file only you can read",
  },
  {
    name: "The daemon, one per computer",
    file: "src/mcp/server.ts, bridge.ts, tools.ts",
    does: "Owns the port and the connection to Chrome. Remembers the current tab of each session.",
    why: "Sessions come and go, and the browser should not go offline with them. Two agents share one Chrome and never each other's tab.",
    link: "WebSocket on 127.0.0.1: the daemon proves who it is before the extension says anything",
  },
  {
    name: "The extension's service worker",
    file: "src/background/workspace.ts, tools/",
    does: "Decides whose a tab is, whether Vixi may act on it, how input is sent, and what is hidden from the result.",
    why: "Every rule sits in one place that a page cannot reach. Chrome stops this worker after about 30 idle seconds, so its state is saved and read back.",
    link: "chrome.debugger for input and screenshots, chrome.scripting for the page",
  },
  {
    name: "The tab",
    file: "src/page/agent.js, overlay.ts",
    does: "A script writes the outline, finds elements and measures them. Another draws the border, the cursor and the Stop button.",
    why: "Only the page knows what is on top of what. The overlay lives in a closed shadow root, so page styles cannot touch it and page reads do not see it.",
  },
];

const sample = bench.sample as Record<string, { tokens: number; text: string }>;
/** The outline alone, without the lines around it that say which page it is, moved to the left edge. */
const outline = (server: string) => {
  const text = sample[server]!.text.replace(/http:\/\/localhost:\d+/g, "https://example.com");
  const body =
    server === PLAYWRIGHT
      ? text.slice(text.indexOf("```yaml") + 8, text.lastIndexOf("```"))
      : server === DEVTOOLS
        ? text.replace(/^## Latest page snapshot\n/, "")
        : text.slice(text.indexOf("\n\n") + 2);
  const lines = body.split("\n").filter((line) => line.trim());
  const indent = Math.min(...lines.map((line) => line.search(/\S/)));
  return lines.map((line) => line.slice(indent)).join("\n");
};

const tokenChoices = [
  [
    "Results say what changed.",
    "A click returns one line: what was hit, whether the address changed, which tab opened. The page is sent again only when the agent asks for it.",
  ],
  [
    "Reads can be narrow.",
    "find returns the matching lines, with the rest of the table row. A handle for a named part of the page reads just that part.",
  ],
  [
    "Handles outlive changes.",
    "e12 is a weak reference to the element itself, not a selector or a number from the last snapshot. When the page around it changes, the agent does not have to read it all again to go on.",
  ],
  [
    "Names instead of a look first.",
    "The agent can say Edit, near Staging, and leave the search to Vixi. A page it has not read costs nothing.",
  ],
  [
    "Batches remove whole requests.",
    "A form is one request and not ten. That saves the most, because each request sends everything before it again.",
  ],
  [
    `The tool list is ${number(total(VIXI).toolList)} tokens.`,
    `It is part of every request. Playwright MCP's is ${number(total(PLAYWRIGHT).toolList)} and Chrome DevTools MCP's ${number(total(DEVTOOLS).toolList)}, which also buys performance tools that Vixi does not have.`,
  ],
] as const;

const form = "Fill in";
const lanes = servers.map((s) => ({
  name: names[s],
  calls: taskFor(form, s).calls,
  ms: taskFor(form, s).ms,
}));
const covered = servers.map((s) => ({ name: names[s], ms: taskFor("Click a button under", s).ms }));

const waits = [
  [
    "A click on its own",
    "350 ms",
    "The agent reads the result next, so the page gets time to react.",
  ],
  [
    "A click between two steps of a batch",
    "50 ms",
    "Nobody reads the page yet. It is enough to see a navigation begin.",
  ],
  [
    "A target that is not there yet",
    "up to 2 s",
    "A menu may still be opening. Vixi looks again and goes on the moment it can. While the page is loading, it gives it 5 seconds.",
  ],
  [
    "A target that something covers",
    "up to 1 s",
    "A loading spinner goes away by itself. What stays longer is a banner, so the call fails and names it.",
  ],
] as const;

// A circle of radius 80, as the page sees it: the points that keep straight lines within 1 px, and what is left when
// Chrome merges the moves in between.
const ring = (n: number, cx: number) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI - Math.PI / 2;
    return [cx + 80 * Math.cos(a), 100 + 80 * Math.sin(a)].map((v) => v.toFixed(1));
  });
const circles = [
  { label: "No waiting: moves are merged", points: ring(8, 100) },
  { label: "Vixi: waits for the points that matter", points: ring(20, 100) },
];

const handshake = [
  { from: "ext", text: "Connects with a random nonce. No token yet." },
  { from: "daemon", text: "Signs the nonce and its own port number (ECDSA P-256)." },
  {
    from: "ext",
    text: "Checks it against the key saved when you paired. Only then sends its token.",
  },
  { from: "daemon", text: "Checks the token. Calls can start." },
] as const;

const threats = [
  [
    "A program takes the port while the daemon is off",
    "It cannot sign the challenge, so it never gets the token. The port number is signed too: it cannot pass the challenge on to the real daemon.",
  ],
  [
    "A website tries to reach the daemon",
    "It listens on loopback only, refuses other host names and web origins, and sends no CORS headers. Pairing needs a click in the extension.",
  ],
  [
    "The tab moves to a forbidden address between the check and the click",
    "The address is checked before, after, and once more inside the page by the script that does the work.",
  ],
  [
    "A page asks the model to upload an SSH key",
    "Files come only from allowed folders, after links are resolved, and never from names that start with a dot.",
  ],
  [
    "A result holds a password or a token",
    "One function sees every result on its way out and masks secrets, whichever tool made it. A script the agent writes itself is the exception, and can be turned off.",
  ],
] as const;

const proofs = [
  "A click lands on the button that was meant, also while it moves, and the cursor is on it at that moment.",
  "A popup from the agent's tab is found, and the user's tab stays in front.",
  "The user's own tabs never get a script.",
  "Stop ends a batch between two steps, even one told to go on after errors.",
  "A screenshot neither makes the page draw at another size nor makes it flicker, checked frame by frame.",
  "A quick circle still comes out round.",
  "A program squatting on the port gets neither the token nor control.",
];

function Live() {
  return (
    <Part
      id="live"
      title="Watch it live, in the chat"
      lead="In T3 Code and Vixi, the chat shows the tab your agent is in. There is nothing to turn on."
    >
      <div className="mt-12">
        <Films folder="vixi-chrome" films={[live]} />
      </div>
      <ul className="mt-14 grid gap-4 sm:gap-5 lg:grid-cols-3">
        {liveRules.map(([title, body], i) => (
          <li key={title}>
            <InfoCard title={title} body={body} index={i} />
          </li>
        ))}
      </ul>
      <p className="feature-note vc-note">
        In both apps it works with Codex, and with Claude Code 2.1.301 or later. Not in Firefox and
        Zen yet. <a href={source("docs/PREVIEW.md")}>How it works</a> and{" "}
        <a href={source("SECURITY.md#the-live-preview")}>who can see it</a>.
      </p>
    </Part>
  );
}

function Results() {
  return (
    <Part
      id="results"
      tone="mist"
      title="The same eight tasks, three tools"
      lead="Forms, late menus, frames from other sites, drags, new tabs, covered buttons. All three tools finish them. The difference is what it costs."
    >
      <SummaryTable names={servers.map((s) => names[s])} rows={summary} />
      <details className="vc-details mt-8">
        <summary>Every task, including the ones Vixi does not win</summary>
        <div className="vc-panel vc-scroll mt-5" tabIndex={0} role="region" aria-label="Every task">
          <table className="vc-table vc-tasks">
            <thead>
              <tr>
                <td />
                {servers.map((s) => (
                  <th key={s} scope="colgroup" colSpan={3}>
                    {names[s]}
                  </th>
                ))}
              </tr>
              <tr>
                <th scope="col">Task</th>
                {servers.map((s) => (
                  <Fragment key={s}>
                    <th scope="col">Calls</th>
                    <th scope="col">Tokens</th>
                    <th scope="col">Seconds</th>
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.map(({ task, cells }) => (
                <tr key={task}>
                  <th scope="row">{task}</th>
                  {cells.map((c) => (
                    <Fragment key={c.server}>
                      <td data-best={c.calls === least(cells, "calls") || undefined}>{c.calls}</td>
                      <td data-best={c.tokens === least(cells, "tokens") || undefined}>
                        {number(c.tokens)}
                      </td>
                      <td data-best={c.ms === least(cells, "ms") || undefined}>{seconds(c.ms)}</td>
                    </Fragment>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="feature-note vc-note">
        Playwright MCP 0.0.88 and Chrome DevTools MCP 1.17.0, each in its own fresh headless
        Chromium on one Apple Silicon Mac, median of {bench.rows[0]!.runs} runs. No model takes
        part, so this measures the tools and not a model's luck. Each tool uses the shortest route
        we found for it, with its own form filling, search and scripts. The tasks are ours, so check
        them: <a href={source("bench/tasks.bench.ts")}>the script</a> and{" "}
        <a href={source("docs/COMPARISON.md")}>the method and its limits</a>. Tokens are counted
        with the public o200k tokenizer.
      </p>

      <Reveal className="mt-20 max-w-[720px] lg:mt-24">
        <h3 className="text-balance font-display text-[clamp(26px,2.8vw,38px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">
          And with a real agent
        </h3>
        <p className="body-lg mt-4 text-muted">
          Gemini Helium did the same eight jobs with each server, one at a time and all in one go.
          It got every one of them done with all three. For one small job there is little between
          them. The more there is to do, the more it adds up.
        </p>
      </Reveal>
      <SummaryTable names={servers.map((s) => names[s])} rows={agentSummary} />
      <p className="feature-note vc-note">
        Medians of 27 trials for each server with Vixi 1.3.1, three of them with all eight jobs, on
        a Mac that was busy with other work. Vixi's browser was running already, as yours is; the
        others start theirs with the first call, which takes about 2 seconds. An earlier round
        showed a bug of ours, which is fixed. See{" "}
        <a href={source("docs/COMPARISON.md#with-a-real-agent")}>
          every job, and where Vixi is no better
        </a>
        .
      </p>
    </Part>
  );
}

function Demos() {
  return (
    <Part
      id="demos"
      title="Agents at work"
      lead="Three recordings of agents using Vixi for Chrome on their own. Costs are API list prices of December 22, 2026. Most of the tokens are the conversation, which the model reads again with every call; 93% to 98% of the input came from the cache."
    >
      <div className="mt-12">
        <Films folder="vixi-chrome" films={demos} />
      </div>
    </Part>
  );
}

function Architecture() {
  return (
    <Part
      id="architecture"
      tone="mist"
      title="The architecture: five layers, each with one job"
      lead="A call goes down through all of them and its answer comes back up. The lines between them are borders: each layer checks what crosses from the one above."
    >
      <Layers layers={layers} why="Why it is separate." />
      <p className="feature-note vc-note">
        The extension has no runtime dependencies, and the server has one, <code>ws</code>. Follow
        one click through the source in{" "}
        <a href={source("docs/ARCHITECTURE.md")}>the architecture guide</a>.
      </p>
    </Part>
  );
}

function Tokens() {
  return (
    <Part id="tokens" title="Why it takes fewer tokens">
      <Text className="mt-8">
        <p>
          A model remembers nothing between requests. Its client sends the whole conversation again
          each time: the list of tools, every call and every result. So a page read early in a task
          is read again with every request after it. Caching makes the repeats cheaper, but they
          still fill the context window.
        </p>
        <pre className="vc-formula" tabIndex={0}>
          <code>
            tokens read = tool list × (calls + 1) + Σ size of result i × requests after it
          </code>
        </pre>
        <p>
          Two things make that number small: small results, and few requests. Small results start
          with how a page is written down. This is one sign-up form, exactly as each tool hands it
          to the model:
        </p>
      </Text>
      <Outlines
        outlines={servers.map((s) => ({
          name: names[s],
          tokens: sample[s]!.tokens,
          text: outline(s),
        }))}
      />
      <Text>
        <p>
          The others write down the accessibility tree, with its paragraphs, wrappers and repeated
          labels. Vixi writes one line for each thing the agent can use, with its name, its state
          and a handle. The structure of the page is still there when the agent asks for the full
          text, which took {number(pageTokens(VIXI))} tokens for five public pages, against{" "}
          {number(pageTokens(DEVTOOLS))} and {number(pageTokens(PLAYWRIGHT))}.
        </p>
      </Text>
      <ul className="mt-14 grid gap-4 sm:gap-5 md:grid-cols-2 lg:grid-cols-6">
        {tokenChoices.map(([lead, rest], i) => (
          <li key={lead} className={i < 3 ? "lg:col-span-2" : "lg:col-span-3"}>
            <InfoCard title={lead} body={rest} index={i % 3} />
          </li>
        ))}
      </ul>
    </Part>
  );
}

function Time() {
  return (
    <Part id="time" tone="mist" title="Why it takes less time">
      <Text className="mt-8">
        <p>
          A click takes milliseconds. The model needs seconds to decide on the next one. So the time
          a task takes is mostly the number of times the model has to be asked. This is the sign-up
          form again: open and read it, fill in seven fields, send it, read the answer.
        </p>
      </Text>
      <Lanes lanes={lanes} />
      <Text>
        <p>
          A batch only pays off if its steps do not wait for nothing. A fixed pause after each click
          is simple and slow, and no pause breaks every menu that takes a moment to open. So how
          long Vixi waits depends on what comes next:
        </p>
      </Text>
      <Reveal as="dl" className="vc-panel vc-waits">
        {waits.map(([what, long, why]) => (
          <div key={what}>
            <dt>{what}</dt>
            <dd className="font-semibold text-ink">{long}</dd>
            <dd>{why}</dd>
          </div>
        ))}
      </Reveal>
      <Text>
        <p>
          The last row matters more than it looks. Before it clicks, Vixi asks the page what is on
          top at that point. If a cookie banner stays there, the agent hears so after a second and
          can close it. That task took {seconds(covered[0]!.ms)} seconds with Vixi,{" "}
          {seconds(covered[1]!.ms)} with Playwright MCP and {seconds(covered[2]!.ms)} with Chrome
          DevTools MCP, which wait about five seconds for the button to come free.
        </p>
      </Text>
    </Part>
  );
}

function Circles() {
  return (
    <div className="vc-circles">
      {circles.map((c, i) => (
        <figure key={c.label} data-ours={i === 1 || undefined}>
          <svg viewBox="0 0 200 200" role="img" aria-label={c.label}>
            <circle cx="100" cy="100" r="80" />
            <polygon points={c.points.map((p) => p.join()).join(" ")} />
            {c.points.map(([x, y]) => (
              <circle key={`${x},${y}`} className="dot" cx={x} cy={y} r="3" />
            ))}
          </svg>
          <figcaption>{c.label}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function HardParts() {
  return (
    <Part id="hard" title="The parts that were hard">
      <HardPart
        title="“Delete, near Staging” must never delete Production"
        href={source("docs/ARCHITECTURE.md#finding-what-the-agent-means")}
        link="Finding what the agent means"
        visual={
          <Code>
            <Dim>Only Production's row has a Delete button</Dim>
            {`
click  name: "Delete", near: "Staging"

`}
            <Dim>Nothing is clicked. The answer:</Dim>
            {`
"Delete" is on the page, but not with
"Staging": e4 by "Production Delete"`}
          </Code>
        }
      >
        <p>
          Naming a button saves the agent a look at the page. It also makes a new mistake possible:
          a click on the wrong one, reported as done. So Vixi never guesses. Names match whole
          words, and the words nearby must be in the same row or card, or in the heading over it. If
          two elements fit, nothing is clicked and the agent gets both to choose from.
        </p>
        <p>
          Pages also move between looking and pressing. The pointer goes there first and follows the
          element until it holds still. Then the page itself reports what the press landed on. If
          that was something else, the agent is told so.
        </p>
      </HardPart>

      <HardPart
        title="Chrome blames the wrong tab"
        href={source("src/background/workspace.ts")}
        link="watchPopups in workspace.ts"
        visual={
          <Code>
            <Dim>DevTools, from the agent's tab</Dim>
            {"\nPage.windowOpen    url: /invoice\n\n"}
            <Dim>Extension API, a moment before or after</Dim>
            {"\ntabs.onCreated     openerTabId: "}
            <em>your tab</em>
            {`
                   url: ""
                   active: true
tabs.onActivated   the new tab`}
          </Code>
        }
      >
        <p>
          The agent clicks a link that opens a new tab. Chrome selects that tab, so you are suddenly
          looking at something else, and it reports that <em>your</em> tab opened it. Trust that,
          and the agent loses its tab. Take any tab that appears after a click, and the agent takes
          one you just opened yourself.
        </p>
        <p>
          Vixi matches two event streams. Each window-open event from the agent's page is good for
          one new tab, and only if the address fits. The two can arrive in either order. A tab you
          open has no such event and stays yours, and the tab you were on comes back to the front.
        </p>
      </HardPart>

      <HardPart
        title="A quick circle became an octagon"
        href={source("src/background/tools/extra.ts")}
        link="chrome_draw in extra.ts"
        visual={<Circles />}
      >
        <p>
          Chrome gives a page one mouse move per frame and merges the rest. Wait for every move to
          be answered, and a stroke meant to take 150 ms takes three seconds. Wait for none, and a
          quick circle loses most of its points.
        </p>
        <p>
          So Vixi sends each move when it is due and waits only for the ones that hold the shape:
          the fewest points between which straight lines stay within one pixel of the path. That is
          the Douglas-Peucker algorithm from map drawing. A straight line needs two, so it is fast.
          A tight spiral needs many, so it is a little slower, and round.
        </p>
      </HardPart>

      <HardPart
        title="Hidden tabs stop drawing"
        href={source("src/background/tools/cdp.ts")}
        link="The debugger's life in cdp.ts"
        visual={
          <Code>
            <Dim>{`// The tab stays in the background. The page
// draws and takes focus as if it did not.`}</Dim>
            {`
Emulation.setFocusEmulationEnabled
  enabled: true

`}
            <Dim>{"// Arrives in the page with isTrusted: true"}</Dim>
            {`
Input.dispatchMouseEvent
  type: "mousePressed"
  x: 412, y: 268, button: "left"`}
          </Code>
        }
      >
        <p>
          Chrome pauses animation frames, slows timers and may never finish a screenshot in a tab
          nobody sees. Vixi attaches Chrome's own debugger and has the page behave as though it were
          in front. Your tab stays selected, and the page gets trusted input, the same as from a
          real mouse. Events made by a script are not trusted, and many sites ignore them.
        </p>
        <p>
          The debugger has a price. Chrome shows a bar in every window while it is attached, and
          every page is resized when the bar comes or goes. So Vixi attaches once, stays attached
          while the model thinks, and lets go when the work has been quiet for a while, or at once
          when you press Stop.
        </p>
      </HardPart>

      <HardPart
        title="A call arrives while its tab is being let go"
        href={source("src/background/workspace.ts")}
        link="release in workspace.ts"
        visual={
          <Code>
            {`async release(tabId, reason = "done") {
  …
  rec.attached = false;
  rec.state = "idle";
  if (!linger) await this.cdp.detach(tabId);

  `}
            <Dim>{`// A call may have started on the tab during the
  // detach: the indicator is then its own.`}</Dim>
            {`
  if (!this.recs.get(tabId)?.attached)
    await this.sendOverlay(tabId, { …, op: "remove" });
}`}
          </Code>
        }
      >
        <p>
          Letting go of a tab takes several messages to Chrome. If a new call comes in between, a
          simple version removes the border and the debugger from under it.
        </p>
        <p>
          JavaScript never interrupts a function between two awaits. So every change of state is
          made before the first one, and a call that arrives later already sees it. Before the last
          step the release looks again, and stops if someone has claimed the tab meanwhile. Work
          that must look before it acts, such as "find the group, or make one", goes through a
          queue.
        </p>
      </HardPart>
    </Part>
  );
}

function Security() {
  return (
    <Part id="security" tone="ink" title="Built for a browser that holds your accounts">
      <Text className="mt-8">
        <p>
          Any program on your computer can listen on a port and wait for the extension to connect.
          So the server has to prove itself first:
        </p>
      </Text>
      <ol className="vc-handshake">
        {handshake.map((step, i) => (
          <Reveal as="li" key={step.text} index={i} className={step.from}>
            <span className="text-[13px] text-muted">
              {step.from === "ext" ? "Extension" : "Daemon"}
            </span>
            <p className="mt-1 text-[16px] leading-snug text-ink">{step.text}</p>
          </Reveal>
        ))}
      </ol>
      <Threats threats={threats} />
      <Text className="mt-10">
        <p>
          <strong>What it cannot do</strong> is make a model immune to being misled. The agent acts
          as you on the sites it opens. Use a client that asks before risky actions, and press Stop
          whenever you want. For passwords, two-factor codes and payments the agent hands the tab to
          you. The <a href={source("SECURITY.md")}>security page</a> lists every protection and its
          limits.
        </p>
      </Text>
    </Part>
  );
}

function Tests() {
  return (
    <Part id="tests" title="How we know it works">
      <Text className="mt-8">
        <p>
          541 unit tests cover the logic. 61 end-to-end tests run the built extension in a real
          Chromium, paired with the real server, on every push. They check what only a browser can
          show:
        </p>
      </Text>
      <Reveal className="mt-10">
        <Checks items={proofs} className="grid gap-x-16 gap-y-4 !space-y-0 md:grid-cols-2" />
      </Reveal>
      <Text className="mt-10">
        <p>
          The benchmark is held to the same standard, and it helps us too. Its first run showed that
          Vixi's search left out the value next to a match in a table, and that an empty column
          could not be named as a place to drop a card. Both are fixed.
        </p>
      </Text>
    </Part>
  );
}

const others = [
  {
    name: "Chrome DevTools MCP",
    use: "records performance traces, runs Lighthouse and takes heap snapshots. Use it to find out why a page is slow.",
  },
  {
    name: "Playwright MCP",
    use: "drives Firefox and WebKit too, and needs no extension, which suits automated tests on a server.",
  },
  {
    name: "Vixi for Chrome",
    use: "is for work in the browser you already use, signed in, while you keep using it.",
  },
];

function Install() {
  return (
    <Part
      id="install"
      title="Install it"
      lead="You need Chrome 116 or newer (or another Chromium browser) and Node.js 22 or newer."
    >
      <div className="mt-12">
        <Films folder="vixi-chrome" films={[setup]} />
      </div>
      <div className="mt-16 max-w-[860px]">
        <InstallSteps
          steps={[
            {
              id: "build",
              text: (
                <>
                  Download <code>vixi-chrome</code> from the{" "}
                  <a href={`${repo}/releases/latest`}>latest release</a> and unpack it where it can
                  stay. Or get the code and build it:
                </>
              ),
              code: `git clone ${repo}.git\ncd vixi-chrome\nnpm ci\nnpm run build:all`,
            },
            {
              id: "load",
              text: (
                <>
                  Open <code>chrome://extensions</code>, turn on Developer mode, choose Load
                  unpacked, and pick the <code>dist</code> folder.
                </>
              ),
            },
            {
              id: "server",
              text: (
                <>
                  Add the MCP server to your agent. In T3 Code and Vixi, that is Settings → Tools →
                  Add server, with <code>node</code> as the command and the path of{" "}
                  <code>dist-mcp/cli.mjs</code> as its argument. For Claude Code:
                </>
              ),
              code: 'claude mcp add vixi-chrome -- node "$PWD/dist-mcp/cli.mjs"',
            },
            {
              id: "connect",
              text: "Ask your agent to “connect my browser”, open the link it gives you, and click Connect.",
            },
          ]}
        />
        <p className="feature-note vc-note">
          Setup for Codex, Gemini CLI and other clients, and for Firefox and Zen, is in the{" "}
          <a href={`${repo}#quick-start`}>README</a>. Vixi for Chrome is free under the MIT license.
        </p>
      </div>
    </Part>
  );
}

function ChromePageBody() {
  return (
    <>
      <FeatureHero
        title="Browser control built for language models"
        lead="Vixi for Chrome lets coding agents work in your own signed-in Chrome, in tabs you are not looking at. It is an open-source extension and MCP server, so it works with Claude Code, Codex, Gemini CLI, Cursor and any other MCP client."
        pose="point"
        repo={repo}
        repoLabel="Read the code"
        docsHref="/docs/vixi-chrome"
        installHref="#install"
      >
        A model pays for a browser tool twice: in tokens for everything it reads, and in seconds for
        every call it makes. This page shows how Vixi keeps both low, what we measured, and the
        parts that were hard to get right.
      </FeatureHero>
      <Live />
      <Results />
      <Demos />
      <Architecture />
      <Tokens />
      <Time />
      <HardParts />
      <Security />
      <Tests />
      <Others tools={others} />
      <Install />
      <FeatureEnd current="chrome" />
    </>
  );
}

export const ChromePage = withPageI18n(ChromePageBody);
