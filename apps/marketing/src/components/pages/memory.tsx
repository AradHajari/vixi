import { VIXI_MEMORY_REPOSITORY_URL } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { Reveal, Section } from "../marketing";
import {
  Bars,
  FeatureEnd,
  FeatureHero,
  FeatureSection,
  FeatureSteps,
  FeatureVideos,
  InstallSteps,
  Note,
  Topics,
} from "./feature";

const PAPER = `${VIXI_MEMORY_REPOSITORY_URL}/blob/main/docs/PAPER.md`;

const VIDEOS = [
  {
    file: "demo",
    width: 1920,
    height: 1080,
    heading: "Tell Claude Code. Codex knows.",
    body: "Claude Code hears a few things about a developer while helping with something else. Codex, opened afterwards in another project, uses them without being told. The map on the right shows each memory as it is saved.",
    note: "98 seconds, uncut and at its original speed. The person is invented. Notices about the account's plan and limits are blanked out.",
  },
  {
    file: "grows",
    width: 1600,
    height: 896,
    heading: "Two years, replayed",
    body: "What matters most is drawn largest. Zoom in, and smaller things appear, then single memories. The map in the app has the same replay button.",
    note: "25 seconds of invented data: 62 memories that arrive over 22 months, then a zoom into one project.",
  },
];

const STEPS = [
  [
    "You talk as usual",
    '"Convert 72F to C. I\'m colourblind, red and green look the same to me." You do not have to say "remember this".',
  ],
  [
    "The agent saves a sentence",
    "It calls remember with one plain sentence and the people, projects or tools it is about. If it replaces an older fact, the old one is kept as history.",
  ],
  [
    "It joins the graph",
    "Memories about the same thing are connected through it. Each mention makes one stronger, and unused ones fade: strength halves every 90 days.",
  ],
  [
    "Another agent finds it",
    "It starts with the strongest facts, and searches for the rest by words, by meaning and by following connections.",
  ],
] as const;

const AGENT_RESULTS = [
  { name: "With the memory", value: 48 },
  { name: "Without it", value: 16 },
];

const SEARCH_RESULTS = [
  ["LongMemEval-S: find an old chat", "89.5", "95.4", "95.6"],
  ["HotpotQA: join 2 facts", "75.5", "86.2", "92.1"],
  ["2WikiMultihopQA: join 2 to 4 facts", "66.0", "69.4", "83.7"],
  ["MuSiQue: join 2 to 4 facts", "45.3", "50.6", "56.0"],
] as const;

const TOPICS = [
  {
    heading: "It stays small",
    body: "An agent reads at most about 1,300 tokens at the start and 165 for each search, whether you have 60 memories or 3,000. A search returns eight at most.",
  },
  {
    heading: "It is yours",
    body: "Everything is one SQLite file in your home folder. There is no account and no server, and the search model runs on your computer. Passwords and keys are refused.",
  },
  {
    heading: "All your computers",
    body: "Point each one at a folder you already share, such as iCloud Drive or Dropbox. The files there are encrypted, and the key is never written to that folder.",
  },
  {
    heading: "Start from what you have said",
    body: "One command reads your past Claude Code and Codex chats and proposes what is worth keeping. It asks before it sends anything to an agent and before it saves.",
  },
];

function MemoryPageBody() {
  return (
    <>
      <FeatureHero
        title="One memory for all your agents"
        lead="Tell Claude Code something once, and Codex, Cursor and the rest know it too. Vixi Memory is open source and works with or without Vixi. You can see everything it knows on a map, and change it."
        pose="memory"
        repo={VIXI_MEMORY_REPOSITORY_URL}
        docsHref="/docs/vixi-memory"
        installHref="#start"
      />
      <FeatureVideos folder="vixi-memory" videos={VIDEOS} />

      <FeatureSection id="how" title="How it works">
        <FeatureSteps steps={STEPS} />
      </FeatureSection>
      <Section tone="mist" aria-label="Good to know">
        <Topics topics={TOPICS} />
      </Section>

      <FeatureSection
        id="results"
        align="left"
        title="Does it work?"
        lead="One agent heard a new fact inside an unrelated request. A different agent was then asked something that depends on it, with 62 other facts in the memory. Right answers, out of 49:"
      >
        <Bars rows={AGENT_RESULTS} max={49} />
        <Note>
          All 49 facts were saved, and none of 30 messages of small talk. We planned 72
          conversations; a usage limit ended the test at 49.
        </Note>
        <p className="body-lg mt-16 text-ink">
          On four public datasets, this is how much of the needed text is in the first five results,
          in percent. Following connections helps when an answer needs several facts.
        </p>
        <div
          className="mt-8 overflow-x-auto rounded-[24px] ring-1 ring-line"
          tabIndex={0}
          role="region"
          aria-label="Search results on public datasets"
        >
          <table className="w-full min-w-[620px] text-start text-[15.5px]">
            <thead className="bg-mist text-[14px] text-muted">
              <tr>
                {["Dataset", "Words only", "Meaning only", "Vixi Memory"].map((heading, i) => (
                  <th
                    key={heading}
                    scope="col"
                    className={`px-6 py-4 font-medium ${i ? "text-end" : "text-start"}`}
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {SEARCH_RESULTS.map(([name, words, meaning, all]) => (
                <tr key={name}>
                  <th scope="row" className="px-6 py-4 text-start font-medium text-ink">
                    {name}
                  </th>
                  <td className="px-6 py-4 text-end tabular-nums text-muted">{words}</td>
                  <td className="px-6 py-4 text-end tabular-nums text-muted">{meaning}</td>
                  <td className="px-6 py-4 text-end font-semibold tabular-nums text-iris">{all}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Note>
          HippoRAG 2, a research system that has a large language model read every text first,
          reports higher scores on the last three: 96.3, 90.4 and 74.7.{" "}
          <a href={PAPER}>The paper</a> has the method, what failed along the way, and the limits.
        </Note>
      </FeatureSection>

      <FeatureSection
        id="in-vixi"
        tone="ink"
        title="Built into Vixi"
        lead="In Vixi, the map is one click away in the sidebar, in the desktop app and on the web. It is the same memory your agents use outside Vixi."
      >
        <Reveal>
          <img
            src="/vixi-memory/in-vixi.jpg"
            width="1920"
            height="1200"
            loading="lazy"
            decoding="async"
            alt="The Memory window in Vixi: large circles for projects and people, joined by lines, with a search box"
            className="h-auto w-full rounded-[clamp(16px,2.2vw,28px)] ring-1 ring-line"
          />
        </Reveal>
      </FeatureSection>

      <FeatureSection
        id="start"
        align="left"
        title="Install it"
        lead="You need Node.js 22.16 or newer."
      >
        <InstallSteps
          steps={[
            {
              id: "install",
              text: "Install it, and connect the agents you have.",
              code: `npm install -g ${VIXI_MEMORY_REPOSITORY_URL}/releases/latest/download/vixi-memory.tgz\nvixi-memory setup`,
            },
            { id: "restart", text: "Restart your agents, and talk to them as usual." },
            {
              id: "learn",
              text: "Optional: start from your past chats, or look at the map.",
              code: "vixi-memory learn\nvixi-memory open",
            },
          ]}
        />
        <Note className="!mt-10">
          <code>setup</code> connects Claude Code, Codex, Cursor, Gemini CLI and Windsurf. Any other
          MCP client can run <code>vixi-memory mcp</code>. <code>vixi-memory remove</code>{" "}
          disconnects it and keeps your memory. MIT-licensed.
        </Note>
      </FeatureSection>
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
