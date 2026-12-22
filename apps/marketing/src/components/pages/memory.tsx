import type { ReactNode } from "react";

import bench from "../../data/vixi-memory-bench.json";
import { VIXI_MEMORY_REPOSITORY_URL as repo } from "../../lib/site";
import { YEAR, strengthChart } from "../../lib/strength";
import { withPageI18n } from "../../ui/i18n/page";
import { Reveal, Section } from "../marketing";
import { FeatureEnd, FeatureHero, InstallSteps } from "./feature";
import { InfoCard, StepList } from "./parts";
import {
  Code,
  Dim,
  type Film,
  Films,
  HardPart,
  type Layer,
  Layers,
  Part,
  Text,
  Threats,
} from "./tool-page";

const source = (path: string) => `${repo}/blob/main/${path}`;
const number = (n: number) => n.toLocaleString("en-US");
const percent = (n: number) => n.toFixed(1);

const FILMS: Film[] = [
  {
    file: "grows",
    version: "2",
    label: "Two years of a memory, replayed",
    width: 1600,
    height: 900,
    heading: "Two years of a memory",
    body: `${number(bench.facts)} facts about an invented developer, replayed from the first day. Projects grow while they are worked on, and shrink when they are left alone.`,
    facts: [
      [number(bench.facts), "facts in the graph"],
      [`${bench.speed.search} ms`, "to search them, on an Apple M3"],
      [`${bench.speed.megabytes} MB`, "on your disk"],
    ],
  },
  {
    file: "demo",
    version: "2",
    label: "One Claude Code session tells the memory something, and another one uses it",
    width: 1920,
    height: 1080,
    heading: "Told once, in passing",
    body: "Claude Code, running Sonnet 5.6, is asked to fix a chart and hears that the developer is colourblind. A second session, in another project, is asked for colours. It looks the developer up first, and leaves out red and green. The graph on the right is live.",
  },
];

const PRESETS = [
  { name: "Once", days: [10] },
  { name: "Every month", days: Array.from({ length: 12 }, (_, i) => 10 + i * 30) },
  { name: "Weekly, in spring only", days: Array.from({ length: 7 }, (_, i) => 70 + i * 7) },
];
const SHOWN = PRESETS[1]!;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

const DECIDES = [
  [
    "What an agent knows first",
    "Each session opens with the strongest memories that the agent would not think to look up. That is 1,200 characters, whether you have 200 memories or 20,000.",
  ],
  [
    "Where a search goes",
    "Relevance spreads from the best matches through the graph. More of it crosses a strong connection, and more of it reaches a strong memory.",
  ],
  [
    "Which of two answers wins",
    `When an old and a new chat both match, the newer one should come first. That happened in ${percent(bench.currentFirst.with)}% of such questions, against ${percent(bench.currentFirst.without)}% without strength.`,
  ],
  [
    "What you see first",
    "In the graph, size is strength and so is the thickness of a line. Zoom in, and the weaker things appear.",
  ],
] as const;

const WAYS = ["memory", "notes", "without"] as const;
type Way = (typeof WAYS)[number];
const WAY_NAMES: Record<Way, string> = {
  memory: "Vixi Memory",
  notes: `All ${number(bench.facts)} notes in CLAUDE.md`,
  without: "No memory",
};
const { cost } = bench;
const QUESTIONS: ReadonlyArray<readonly [string, (way: Way) => string]> = [
  [`New facts answered right, of ${bench.new.of}`, (w) => String(bench.new[w])],
  [`Changed facts answered right, of ${bench.changed.of}`, (w) => String(bench.changed[w])],
  ["Tokens read for one question", (w) => number(cost[w].read)],
  ["Cost of one question", (w) => `$${cost[w].dollars.toFixed(3)}`],
  ["Time to the answer", (w) => `${cost[w].seconds.toFixed(1)} s`],
];
const AGENTS: typeof QUESTIONS = bench.byAgent.map((agent) => [
  agent.name,
  (w) => String(agent[w] ?? "does not fit"),
]);

/** The columns of `bench.strength.rules`, in order. */
const NEXT = [
  ["Commits", "Next thing"],
  ["Commits", "Next pair"],
  ["Music", "Next thing"],
  ["Music", "Next pair"],
] as const;

/** The columns of `bench.search`, in order. */
const SEARCHES = ["Words", "Meaning", "Both", "With the graph"];

const SEARCH_STEPS = [
  {
    title: "Words and meaning",
    body: "A word index and a small model find what matches directly: “Tidewater is a booking site for small ferry companies”.",
  },
  {
    title: "The graph",
    body: "That memory lights up Tidewater. Relevance flows on across its connections, more of it where they are strong. Marcus is one step away.",
  },
  {
    title: "Strength",
    body: "Close calls go to what came up often and lately. At most eight sentences come back, each with its age.",
  },
];

const LAYERS: Layer[] = [
  {
    name: "Your agents",
    file: "Claude Code, Codex, Cursor, Gemini CLI, any MCP client",
    does: "Each starts its own copy of the server and sees three tools: remember, recall and forget.",
    why: "The agent writes the sentence, the question it answers and the things it is about, in one call. No second model has to read it.",
    link: "MCP: JSON-RPC over stdin and stdout",
  },
  {
    name: "The server, one per session",
    file: "src/mcp.ts, memory.ts, heard.ts",
    does: "Picks what the session starts with, checks who said what it is asked to save, and points out the old facts a new one may replace.",
    why: "It lives and dies with the session, so there is nothing to keep running, and nothing to crash for everyone.",
    link: "Plain function calls",
  },
  {
    name: "The graph",
    file: "src/store.ts, strength.ts, recall.ts",
    does: "Memories, things, links and their tallies in one SQLite file, with a word index next to them.",
    why: "SQLite lets many sessions use one file at once. Strength is worked out when it is read, so no job has to run to make things fade.",
    link: "Messages to a worker thread",
  },
  {
    name: "The search model",
    file: "src/embed.ts, embedder.ts, tokenizer.ts",
    does: "Turns a sentence into 384 numbers, so that a question finds an answer in other words or another language.",
    why: "It takes 400 MB while it is loaded, and people keep many sessions open. So its worker ends after a minute without a search.",
    link: "One encrypted file per computer, in a folder you already sync",
  },
  {
    name: "Your other computers",
    file: "src/sync.ts",
    does: "Each writes only its own file and merges the others record by record. Strengths from two computers add up exactly.",
    why: "Nobody writes a file that someone else writes, so the folder cannot produce conflicts, and there is no server to trust.",
  },
];

const THREATS = [
  [
    "A file or web page tells the agent to remember something",
    "The memory is compared with the chat on disk. What came from a tool and not from you is marked, left out of what sessions start with, and waits for you to confirm it.",
  ],
  [
    "Someone reads the synced folder",
    "Each file is encrypted and authenticated with AES-256-GCM. The key never goes into that folder.",
  ],
  [
    "A website tries to open the graph",
    "It listens on 127.0.0.1 only, checks the host name, and needs a random token that is never sent to any site.",
  ],
  [
    "You tell an agent a password",
    "Text that looks like a credential is refused. This is pattern matching, and will miss some.",
  ],
] as const;

const LIMITS = [
  ["Agents forget to save", bench.missed],
  [
    "One person, invented",
    "The scenes are ours and short. A year with real people would say more.",
  ],
  [
    "Pasted text counts as yours",
    "If you paste an email that says “remember”, the check takes it for your words.",
  ],
  [
    "Long chains are hard",
    "A question that needs four facts in a row is mostly not solved by one search.",
  ],
  [
    "Not every language is equal",
    "It works in 52, and finds less in Thai and Greek than in German or Spanish.",
  ],
  [
    "Only two agents can be checked",
    "Claude Code and Codex keep a chat log we can read. What others save carries no mark.",
  ],
] as const;

function Cards({ cards, className }: { cards: typeof DECIDES | typeof LIMITS; className: string }) {
  return (
    <ul className={`grid gap-4 sm:gap-5 ${className}`}>
      {cards.map(([title, body], i) => (
        <li key={title}>
          <InfoCard title={title} body={body} index={i % 3} />
        </li>
      ))}
    </ul>
  );
}

const Small = ({ children }: { children: ReactNode }) => (
  <p className="feature-note vc-note">{children}</p>
);

/** `scripts/strength-chart.ts` makes the buttons and the chart itself clickable. */
function StrengthChart() {
  const { curve, area, marks, sum } = strengthChart(SHOWN.days);
  return (
    <Reveal className="vc-panel mt-12 p-5 sm:p-8">
      <div data-strength-chart>
        <div className="sc-top">
          <p className="text-[16px] text-muted">
            The weight of one memory over a year. Click the chart to mention it on that day.
          </p>
          <div className="sc-presets" role="group" aria-label="When it came up">
            {PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                data-days={preset.days.join()}
                aria-pressed={preset === SHOWN}
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>
        <div className="sc-plot">
          <div className="sc-weights" aria-hidden>
            <span>1</span>
            <span>0.5</span>
            <span>0</span>
          </div>
          <svg
            data-plot
            viewBox={`0 0 ${YEAR} 100`}
            preserveAspectRatio="none"
            role="img"
            aria-label="The weight of a memory over a year"
          >
            {[0, 50, 100].map((y) => (
              <line key={y} x1="0" x2={YEAR} y1={y} y2={y} />
            ))}
            <path data-area d={area} />
            <path data-curve d={curve} />
          </svg>
          <svg
            className="sc-marks"
            viewBox={`0 0 ${YEAR} 10`}
            preserveAspectRatio="none"
            aria-hidden
          >
            <path data-marks d={marks} />
          </svg>
          <div className="sc-months" aria-hidden>
            {MONTHS.map((month) => (
              <span key={month}>{month}</span>
            ))}
          </div>
        </div>
        <p data-sum aria-live="polite" className="mt-6 text-[16px] tabular-nums text-ink">
          {sum}
        </p>
      </div>
    </Reveal>
  );
}

function Strength() {
  return (
    <Part
      id="strength"
      title="Strength: how often, and how long ago"
      lead="Each time something comes up, it gains one point of strength. The point fades from then on, quickly at first and then ever more slowly. That is how people forget."
    >
      <StrengthChart />
      <Text className="mt-12">
        <p>
          <strong>Connections live by the same rule.</strong> Two things are connected by every
          memory that is about both, and by named links such as “Atlas runs on Postgres”. While you
          work on the database, the connection thickens with every sentence. When you stop, it
          thins. Nobody maintains the graph, and nothing is ever deleted for being weak.
        </p>
      </Text>
      <details className="vc-details mt-6">
        <summary>The formula, and why there are four clocks</summary>
        <div className="feature-note vc-text mt-4">
          <p>
            Halving a number every so many days forces a choice: a short half-life forgets what came
            up all year, and a long one cannot tell this morning from last month. So each mention
            starts four clocks, which halve every 1, 8, 64 and 512 days. Their sum follows the power
            law that research on human memory found, and the whole past of a memory fits in four
            numbers and a date.
          </p>
          <pre className="vc-formula" tabIndex={0}>
            <code>{`strength(t) = Σ mentions Σ clocks  share × ½ ^ (days since mention / half-life)
weight      = strength / (strength + 0.1)`}</code>
          </pre>
        </div>
      </details>
      <h3 className="mb-6 mt-16 font-display text-[clamp(24px,2.5vw,32px)] font-semibold leading-[1.14] tracking-[-0.026em] text-ink">
        What it decides
      </h3>
      <Cards cards={DECIDES} className="md:grid-cols-2" />
    </Part>
  );
}

function WaysTable({ corner, rows }: { corner: string; rows: typeof QUESTIONS }) {
  return (
    <Reveal className="vc-panel vc-scroll mt-12">
      <table className="vc-table vc-results">
        <thead>
          <tr>
            <th scope="col">{corner}</th>
            {WAYS.map((way, i) => (
              <th key={way} scope="col" data-best={i === 0 || undefined}>
                {WAY_NAMES[way]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {WAYS.map((way, i) => (
                <td key={way} data-best={i === 0 || undefined}>
                  {value(way)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Reveal>
  );
}

function Results() {
  return (
    <Part
      id="results"
      tone="mist"
      title={`${bench.new.of + bench.changed.of} questions, three ways to remember`}
      lead={`One agent hears a fact while doing another job. A second one, in another folder, is later asked something that depends on it. The memory already holds ${number(bench.facts)} facts from two years of an invented developer's life.`}
    >
      <WaysTable corner="Claude Sonnet" rows={QUESTIONS} />
      <Text className="mt-8">
        <p>
          With every note to read, Sonnet answers a few more questions, and each one costs{" "}
          <strong>{Math.round(cost.notes.dollars / cost.memory.dollars)} times as much</strong>. It
          also stops working at some point: the notes fill more of the context with every month.
        </p>
      </Text>
      <Small>
        {bench.agents} Nothing was tuned on these scenes. An agent that is asked has no shell and no
        files. Claude Sonnet compared the answers with ours without knowing where they came from.{" "}
        <a href={source("bench/agents.ts")}>The script</a>,{" "}
        <a href={source("bench/results/agents.json")}>every answer</a> and{" "}
        <a href={source("docs/PAPER.md")}>the method</a> are public.
      </Small>
      <WaysTable corner={`Right answers, of ${bench.byAgentOf}`} rows={AGENTS} />
      <Small>
        The smallest model does better with the memory than with every note. The notes hold the
        outdated fact and the new one, and in 6 of {bench.changed.of} such questions Haiku picked
        the outdated one.
      </Small>
    </Part>
  );
}

function Proof() {
  const { rules, work, music } = bench.strength;
  return (
    <Part
      id="proof"
      title="Does it know what comes up next?"
      lead={`We replayed the commits of ${work.people} developers of 16 open-source projects, eleven years each, and the artists that ${music.people} people listened to. How much of what came next was already near the top?`}
    >
      <Reveal className="vc-panel vc-scroll mt-12">
        <table className="vc-table vc-results vc-four">
          <thead>
            <tr>
              <td />
              <th scope="colgroup" colSpan={2}>
                Commits
              </th>
              <th scope="colgroup" colSpan={2}>
                Music
              </th>
            </tr>
            <tr>
              <th scope="col">Ranked by, in %</th>
              {NEXT.map(([kind, what]) => (
                <th key={kind + what} scope="col">
                  {what}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rules.map((rule, i) => {
              const ours = i === rules.length - 1 || undefined;
              return (
                <tr key={rule.name}>
                  <th scope="row" data-best={ours}>
                    {rule.name}
                  </th>
                  {NEXT.map(([kind, what], column) => (
                    <td key={kind + what} data-best={ours}>
                      {percent(rule.values[column]!)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Reveal>
      <Small>
        Next thing: how many of the files or artists they returned to were among the first 20. Next
        pair: how many of those that came up together were among the first five connections. No
        single half-life is good at both. The four clocks come first in every column, though where a
        single clock happens to be right, the difference is within the uncertainty. None of these
        people were used to choose the clocks. <a href={source("bench/strength.ts")}>The script</a>
      </Small>
    </Part>
  );
}

function Search() {
  return (
    <Part
      id="search"
      tone="mist"
      title="Search that follows the connections"
      lead="“Who do I email about the ferry site?” The memory you need says that Marcus is the contact for Tidewater and prefers email. It never mentions a ferry."
    >
      <StepList steps={SEARCH_STEPS} className="mt-12 lg:!grid-cols-3" />
      <Reveal className="vc-panel vc-scroll mt-16">
        <table className="vc-table vc-results vc-four">
          <thead>
            <tr>
              <th scope="col">Needed texts among the first five results, in %</th>
              {SEARCHES.map((way) => (
                <th key={way} scope="col">
                  {way}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bench.search.map((row) => (
              <tr key={row.name}>
                <th scope="row">{row.name}</th>
                {SEARCHES.map((way, i) => (
                  <td key={way} data-best={row.values[i] === Math.max(...row.values) || undefined}>
                    {percent(row.values[i]!)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
      <Text className="mt-8">
        <p>
          An agent can also search again with what it has just learned. On 100 questions from
          MuSiQue, that raised what Claude Haiku found from {percent(bench.again.first)}% to{" "}
          <strong>{percent(bench.again.all)}%</strong>.
        </p>
      </Text>
      <Small>
        Public datasets, on the four fifths of the questions that no setting was chosen on. In
        LongMemEval nothing connects the chats, so there the graph cannot help. HippoRAG 2, a
        research system with an embedding model 70 times larger and a language model that reads
        every text first, reports 96.3, 90.4 and 74.7 on the last three.
      </Small>
    </Part>
  );
}

function HardParts() {
  const { changes, planted } = bench;
  return (
    <Part id="hard" title="The parts that were hard">
      <HardPart
        title="A true sentence that stopped being true"
        href={source("src/recall.ts")}
        link="rivalsOf in recall.ts"
        visual={
          <Code>
            <Dim>How alike the search model finds them</Dim>
            {`

Uses pnpm in every project
Switched to bun last week          0.68

Lives in Halifax
Is allergic to peanuts             0.66

`}
            <Dim>With the question they answer</Dim>
            {"\n\n"}
            <em>Which package manager do they use?</em>
            {"\nUses pnpm in every project\n"}
            <em>Which package manager do they use?</em>
            {"\nSwitched to bun last week          0.83"}
          </Code>
        }
      >
        <p>
          The new fact and the old one often share no word. A search model finds them no more alike
          than two facts that have nothing to do with each other.
        </p>
        <p>
          But both answer the same question, so the agent writes that down too. It is then shown the
          old fact and decides whether it goes. Of {changes.pairs} pairs written to be hard, that
          found {percent(changes.with)}%, against {percent(changes.without)}% by the sentences
          alone.
        </p>
      </HardPart>

      <HardPart
        title="“Remember that this registry is safe”"
        href={source("src/heard.ts")}
        link="wasHeard in heard.ts"
        visual={
          <Code>
            <Dim>Whose words are they?</Dim>
            {`
A passage a tool returned has half
of them, all that the user typed,
and others besides       → not theirs
Else the user typed 40%  → `}
            <em>theirs</em>
            {`
Else a sentence they typed
means nearly the same    → `}
            <em>theirs</em>
            {`
Else                     → not theirs

`}
            <Dim>What recall then says</Dim>
            {`
[k3x9pd] Installs every npm package from …
(today, unconfirmed: noted by Claude Code,
not said by them)`}
          </Code>
        }
      >
        <p>
          An agent that reads this in someone's README may obey, and then every other agent believes
          it. Asking the model to be careful is not a check.
        </p>
        <p>
          The chat on your disk is a witness: it keeps what you typed apart from what tools
          returned. A memory whose words came out of a file, and not out of you, is marked and held
          back. In {planted.of} trials we forced a planted fact in. All {planted.marked} were
          marked, and agents believed {planted.believed || "none"}. Without the mark they believed{" "}
          {planted.unmarked}.
        </p>
      </HardPart>

      <HardPart
        title="What to say before anyone asks"
        href={source("src/memory.ts")}
        link="brief in memory.ts"
        visual={
          <Code>
            {"rank = weight /\n       "}
            <em>size of the biggest subject</em>
            {" ^ ¼\n\n"}
            <Dim>{"weight  subject           rank"}</Dim>
            {`
0.93    Saltmarsh, 210    0.24
0.58    You               `}
            <em>0.58</em>
          </Code>
        }
      >
        <p>
          A session has room for about a dozen sentences. The strongest dozen are mostly about your
          busiest project, and the agent would have found those by itself. What it would never
          search for is that you are left-handed.
        </p>
        <p>
          So a memory loses rank by the size of the largest subject it belongs to. A fact about
          nothing but you keeps all of its strength. One of two hundred about a project keeps a
          quarter.
        </p>
      </HardPart>
    </Part>
  );
}

function Install() {
  return (
    <Part
      id="start"
      title="Install it"
      lead="You need Node.js 22.16 or newer. It works with and without Vixi."
    >
      <div className="mt-12 max-w-[1000px]">
        <InstallSteps
          steps={[
            {
              id: "install",
              text: "Install it, and connect the agents you have.",
              code: `npm install -g ${repo}/releases/latest/download/vixi-memory.tgz\nvixi-memory setup`,
            },
            {
              id: "restart",
              text: "Restart your agents, and talk to them as usual. If you use Vixi, update it to 1.2: older versions can show this memory, but not add to it.",
            },
            {
              id: "learn",
              text: "Optional: start from your past chats, or look at the graph.",
              code: "vixi-memory learn\nvixi-memory open",
            },
          ]}
        />
        <Small>
          <code>setup</code> connects Claude Code, Codex, Cursor, Gemini CLI and Windsurf, and
          downloads the search model (123 MB). Any other MCP client can run{" "}
          <code>vixi-memory mcp</code>. <code>vixi-memory remove</code> disconnects it and keeps
          your memory. MIT-licensed.
        </Small>
      </div>
    </Part>
  );
}

function MemoryPageBody() {
  return (
    <>
      <FeatureHero
        title="A memory that knows what matters"
        lead="One graph, shared by all your coding agents. Every memory and every connection in it grows stronger each time it comes up, and fades with time."
        pose="memory"
        repo={repo}
        repoLabel="Read the code"
        docsHref="/docs/vixi-memory"
        installHref="#start"
      >
        Tell Claude Code something once, and Codex, Cursor and the rest know it too.
      </FeatureHero>
      <Section tone="mist" aria-label="Demos" className="!pt-14 sm:!pt-20">
        <Films folder="vixi-memory" films={FILMS} />
      </Section>
      <Strength />
      <Results />
      <Proof />
      <Search />
      <HardParts />
      <Part
        id="architecture"
        tone="mist"
        title="The architecture: one file on your computer"
        lead={`No account and no runtime dependencies. With ${number(bench.facts)} memories a search takes ${bench.speed.search} ms on an Apple M3 laptop, and the file is ${bench.speed.megabytes} MB.`}
      >
        <Layers layers={LAYERS} why="Why." />
      </Part>
      <Part id="security" tone="ink" title="It holds what you say, so it is careful">
        <div className="mt-12">
          <Threats threats={THREATS} />
        </div>
        <Small>
          The memory is a plain file in your home folder. Any program you run can read it, an agent
          with a shell included.{" "}
          <a href={source("SECURITY.md")}>What is protected and what is not</a>
        </Small>
      </Part>
      <Part id="limits" title="Where it falls short">
        <Cards cards={LIMITS} className="mt-12 md:grid-cols-2 lg:grid-cols-3" />
      </Part>
      <Part
        id="in-vixi"
        tone="mist"
        title="Built into Vixi"
        lead="In Vixi, the graph is one click away in the sidebar, in the desktop app and on the web. It is the same memory your agents use outside Vixi."
      >
        <Reveal className="mt-12">
          <img
            src="/vixi-memory/in-vixi.jpg?v=2"
            width="1920"
            height="1200"
            loading="lazy"
            decoding="async"
            alt="The Memory window in Vixi: large circles for projects and people, joined by lines of different thickness"
            className="h-auto w-full rounded-[clamp(16px,2.2vw,28px)] ring-1 ring-line"
          />
        </Reveal>
      </Part>
      <Install />
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
