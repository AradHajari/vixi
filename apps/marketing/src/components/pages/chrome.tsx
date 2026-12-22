import { type CSSProperties, Fragment, type ReactNode } from "react";

import bench from "../../data/vixi-chrome-bench.json";
import { VIXI_CHROME_REPOSITORY_URL as repo } from "../../lib/site";
import { cx } from "../../ui/cx";
import { withPageI18n } from "../../ui/i18n/page";
import { Reveal, Section, SectionHeading, type SectionTone } from "../marketing";
import { DemoVideo } from "./demo-video";
import { FeatureEnd, FeatureHero, InstallSteps } from "./feature";
import { Checks, InfoCard } from "./parts";

const source = (path: string) => `${repo}/blob/main/${path}`;
const number = (n: number) => n.toLocaleString("en-US");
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
].map((row) => {
  const values = servers.map(row.value);
  const best = row.more ? Math.max(...values) : Math.min(...values);
  return {
    label: row.label,
    cells: values.map((v, i) => ({ server: servers[i]!, text: row.show(v), best: v === best })),
  };
});

const tasks = [...new Set(bench.rows.map((r) => r.task))].map((task) => ({
  task,
  cells: servers.map((s) => bench.rows.find((r) => r.task === task && r.server === s)!),
}));
type Cells = (typeof tasks)[number]["cells"];
const least = (cells: Cells, what: "calls" | "tokens" | "ms") =>
  Math.min(...cells.map((cell) => cell[what]));
const taskFor = (start: string, server: string) =>
  bench.rows.find((r) => r.task.startsWith(start) && r.server === server)!;

/** A new film under an old name needs a new `version`, or browsers keep showing the old one. */
const demos: {
  file: string;
  version: string;
  model: string;
  heading: string;
  body: string;
  /** Small print under the body: limits and credits. */
  note?: string;
  facts: [value: string, what: string][];
}[] = [
  {
    file: "sheets",
    version: "1.2.3",
    model: "Gemini Helium",
    heading: "Five cities, one spreadsheet",
    body: "Gemini Helium reads population and area from five Wikipedia tabs, fills in a Google Sheet, adds formulas, sorts and formats it, and makes a chart. The grid is one canvas with no elements in it, so there the model works from screenshots and coordinates.",
    facts: [
      ["35", "tool calls"],
      ["119", "steps, in 16 batches"],
      ["5", "pages open at once"],
    ],
  },
  {
    file: "cpu6502",
    version: "2",
    model: "Claude Sonnet 5.6",
    heading: "A CPU, rebuilt from its silicon",
    body: "Five Claude Sonnet 5.6 agents work out how the 6502, the CPU of the Apple II, is built from the 3,510 transistors of the real chip, and rebuild it in a logic simulator that is one large canvas. The rebuilt CPU then runs a program. On random test programs it matches a simulation of the chip in every cycle. The agents built the CPU in 2 hours; from the request to the published demo it took 2 hours and 24 minutes. Reworking, testing and publishing the browser tool itself took about 15 and a half hours.",
    note: "Interrupts and undocumented instructions are left out. Transistor data: Greg James and the Visual 6502 project.",
    facts: [
      ["10,180", "steps, in 1,472 tool calls"],
      ["2 hours", "from silicon to a running program"],
      ["35,924", "test cycles, no difference"],
    ],
  },
  {
    file: "starry-night",
    version: "1.2.3",
    model: "Gemini Helium",
    heading: "The Starry Night, by mouse",
    body: "Gemini Helium looks at Van Gogh's painting and paints it in a browser copy of MS Paint. It wrote small programs that work out the brush strokes, sent them in nine batches, and looked at the canvas after each one.",
    facts: [
      ["1,031", "strokes"],
      ["9", "batches"],
      ["12", "screenshots taken"],
    ],
  },
];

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
const mostCalls = Math.max(...lanes.map((l) => l.calls));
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
    "A step whose target is not there yet",
    "up to 2 s",
    "A menu may still be opening. The step tries again and goes on the moment it can.",
  ],
  [
    "A target that something covers",
    "none, on its own",
    "The call fails at once and names what is in the way.",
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
  "A popup from the agent's tab is found, and the user's tab stays in front.",
  "The user's own tabs never get a script.",
  "Stop ends a batch between two steps, even one told to go on after errors.",
  "A screenshot neither makes the page draw at another size nor makes it flicker, checked frame by frame.",
  "A quick circle still comes out round.",
  "A program squatting on the port gets neither the token nor control.",
];

function Part({
  id,
  title,
  lead,
  tone,
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  tone?: SectionTone;
  children: ReactNode;
}) {
  return (
    <Section id={id} tone={tone} aria-labelledby={`${id}-title`}>
      <Reveal>
        <SectionHeading align="left" title={<span id={`${id}-title`}>{title}</span>} lead={lead} />
      </Reveal>
      {children}
    </Section>
  );
}

const Text = ({ children, className }: { children: ReactNode; className?: string }) => (
  <Reveal className={cx("feature-note vc-text", className)}>{children}</Reveal>
);

function Results() {
  return (
    <Part
      id="results"
      tone="mist"
      title="The same eight tasks, three tools"
      lead="Forms, late menus, frames from other sites, drags, new tabs, covered buttons. All three tools finish them. The difference is what it costs."
    >
      <Reveal className="vc-panel vc-scroll mt-12">
        <table className="vc-table vc-results">
          <thead>
            <tr>
              <td />
              {servers.map((s) => (
                <th key={s} scope="col">
                  {names[s]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summary.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {row.cells.map((cell) => (
                  <td key={cell.server} data-best={cell.best || undefined}>
                    {cell.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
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
    </Part>
  );
}

function Demos() {
  return (
    <Part
      id="demos"
      title="Agents at work"
      lead="Three recordings of agents using Vixi for Chrome on their own. Each one names the model that did it."
    >
      <div className="mt-12 space-y-20 lg:space-y-28">
        {demos.map((demo) => (
          <figure key={demo.file}>
            <DemoVideo
              src={`/vixi-chrome/${demo.file}.mp4?v=${demo.version}`}
              poster={`/vixi-chrome/${demo.file}.jpg`}
              label={`${demo.heading}, done by ${demo.model}`}
            />
            <figcaption className="mt-8 grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,1fr)_auto]">
              <div className="max-w-[640px]">
                <h3 className="text-balance font-display text-[clamp(26px,2.8vw,38px)] font-semibold leading-[1.1] tracking-[-0.028em] text-ink">
                  {demo.heading}
                </h3>
                <p className="body-lg mt-4 text-muted">{demo.body}</p>
                {demo.note && (
                  <p className="mt-4 text-[14px] leading-relaxed text-muted">{demo.note}</p>
                )}
              </div>
              <dl className="flex gap-8 sm:gap-12">
                {demo.facts.map(([value, what]) => (
                  <div key={what} className="flex flex-col-reverse justify-end gap-1">
                    <dt className="max-w-[14ch] text-[14px] leading-snug text-muted">{what}</dt>
                    <dd className="font-display text-[clamp(28px,3vw,40px)] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            </figcaption>
          </figure>
        ))}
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
      <ol className="mt-12">
        {layers.map((layer) => (
          <Reveal as="li" key={layer.name}>
            <div className="vc-layer">
              <div>
                <h3 className="font-display text-[20px] font-semibold leading-tight tracking-[-0.018em] text-ink">
                  {layer.name}
                </h3>
                <p className="mt-2 font-mono text-[12.5px] leading-relaxed text-muted">
                  {layer.file}
                </p>
              </div>
              <p>{layer.does}</p>
              <p>
                <strong>Why it is separate.</strong> {layer.why}
              </p>
            </div>
            {layer.link && <p className="vc-link">{layer.link}</p>}
          </Reveal>
        ))}
      </ol>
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
      <div className="vc-outlines">
        {servers.map((s, i) => (
          <Reveal as="figure" key={s} index={i}>
            <figcaption>
              <span>{names[s]}</span>
              <span>{number(sample[s]!.tokens)} tokens</span>
            </figcaption>
            <pre tabIndex={0} data-ours={s === VIXI || undefined}>
              <code>{outline(s)}</code>
            </pre>
          </Reveal>
        ))}
      </div>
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

function Lanes() {
  return (
    <Reveal className="vc-panel vc-lanes">
      <div role="img" aria-label={lanes.map((l) => `${l.name}: ${l.calls} calls`).join(", ")}>
        {lanes.map((lane, i) => (
          <div key={lane.name} className="vc-lane" data-ours={i === 0 || undefined}>
            <span>{lane.name}</span>
            <span className="vc-track" style={{ "--calls": mostCalls } as CSSProperties}>
              {Array.from({ length: lane.calls }, (_, call) => (
                <span key={call}>
                  <i />
                  <b />
                </span>
              ))}
            </span>
            <span className="text-end tabular-nums">{lane.calls} calls</span>
          </div>
        ))}
      </div>
      <p className="vc-key">
        <span>
          <i /> the model decides
        </span>
        <span>
          <b /> the tool acts
        </span>
      </p>
    </Reveal>
  );
}

function Time() {
  return (
    <Part id="time" tone="mist" title="Why it takes less time">
      <Text className="mt-8">
        <p>
          A click takes milliseconds. The model needs seconds to decide on the next one. So the time
          a task takes is mostly the number of times the model has to be asked. This is the sign-up
          form again: read it, fill in seven fields, send it, read the answer.
        </p>
      </Text>
      <Lanes />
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
          top at that point. If a cookie banner is there, the agent hears so at once and can close
          it. That task took {seconds(covered[0]!.ms)} seconds with Vixi, {seconds(covered[1]!.ms)}{" "}
          with Playwright MCP and {seconds(covered[2]!.ms)} with Chrome DevTools MCP, which wait
          about five seconds for the button to come free.
        </p>
      </Text>
    </Part>
  );
}

function HardPart({
  title,
  link,
  file,
  children,
  visual,
}: {
  title: string;
  link: string;
  file: string;
  children: ReactNode;
  visual: ReactNode;
}) {
  return (
    <article className="vc-hard">
      <Reveal className="feature-note vc-text !max-w-none">
        <h3 className="text-balance font-display text-[clamp(24px,2.5vw,32px)] font-semibold leading-[1.14] tracking-[-0.026em] text-ink">
          {title}
        </h3>
        {children}
        <p className="!text-[15px]">
          <a href={source(file)}>{link}</a>
        </p>
      </Reveal>
      <Reveal index={2} className="min-w-0">
        {visual}
      </Reveal>
    </article>
  );
}

const Code = ({ children }: { children: ReactNode }) => (
  <pre className="vc-code" tabIndex={0}>
    <code>{children}</code>
  </pre>
);
const Dim = ({ children }: { children: ReactNode }) => <span className="vc-dim">{children}</span>;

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
        title="Chrome blames the wrong tab"
        file="src/background/workspace.ts"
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
        file="src/background/tools/extra.ts"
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
        file="src/background/tools/cdp.ts"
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
        file="src/background/workspace.ts"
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
      <Reveal className="vc-panel vc-scroll">
        <table className="vc-table vc-threats">
          <thead>
            <tr>
              <th scope="col">What could go wrong</th>
              <th scope="col">What stops it</th>
            </tr>
          </thead>
          <tbody>
            {threats.map(([threat, stop]) => (
              <tr key={threat}>
                <th scope="row">{threat}</th>
                <td>{stop}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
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
          365 unit tests cover the logic. 16 end-to-end tests run the built extension in a real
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
          could not be named as a place to drop a card. Both are fixed in this version.
        </p>
      </Text>
    </Part>
  );
}

const OTHERS = [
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

function Others() {
  return (
    <Part id="others" tone="mist" title="When another tool is the better choice">
      <ul className="mt-12 grid gap-4 sm:gap-5 lg:grid-cols-3">
        {OTHERS.map((tool, i) => (
          <Reveal as="li" key={tool.name} index={i} className="lp-card p-7">
            <p className="feature-note text-[17px] leading-relaxed text-muted">
              <strong>{tool.name}</strong> {tool.use}
            </p>
          </Reveal>
        ))}
      </ul>
    </Part>
  );
}

function Install() {
  return (
    <Part
      id="install"
      title="Install it"
      lead="You need Chrome 116 or newer (or another Chromium browser) and Node.js 22 or newer."
    >
      <div className="mt-12 max-w-[860px]">
        <InstallSteps
          steps={[
            {
              id: "build",
              text: "Get the code and build it.",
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
              text: "Add the MCP server to your agent. For Claude Code:",
              code: 'claude mcp add vixi-chrome -- node "$PWD/dist-mcp/cli.mjs"',
            },
            {
              id: "connect",
              text: "Ask your agent to “connect my Chrome”, open the link it gives you, and click Connect.",
            },
          ]}
        />
        <p className="feature-note vc-note">
          Setup for Codex, Gemini CLI and other clients is in the{" "}
          <a href={`${repo}#quick-start`}>README</a>. Vixi for Chrome is free under the Apache 2.0
          license.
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
      <Results />
      <Demos />
      <Architecture />
      <Tokens />
      <Time />
      <HardParts />
      <Security />
      <Tests />
      <Others />
      <Install />
      <FeatureEnd current="chrome" />
    </>
  );
}

export const ChromePage = withPageI18n(ChromePageBody);
