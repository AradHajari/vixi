import type { ReactNode } from "react";

import { bench, given } from "../../lib/nightbook";
import { NIGHTBOOK_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { PillLink, Reveal, Section } from "../marketing";
import { DemoVideo } from "./demo-video";
import { CodeBlock, FeatureEnd, HairlineList, InstallSteps } from "./feature";
import { PageHero, StepList } from "./parts";
import { Code, Dim, type Film, Films, HardPart, number, Part, Text, Threats } from "./tool-page";

const { compare, cost, limits, search, sharing, study } = bench;
const source = (path: string) => `${repo}/blob/main/${path}`;

const RAW = repo.replace("https://github.com", "https://raw.githubusercontent.com");
const UNIX = `curl -fsSL ${RAW}/main/install.sh | sh`;
const WINDOWS = `irm ${RAW}/main/install.ps1 | iex`;

const STAGED =
  "The words are the agents' own. The coffee shop is made up, and the waiting is cut out.";
const FILMS = [
  {
    file: "tell-one-ask-another",
    label: "Claude Code is told something, and Codex knows it",
    heading: "Tell one, ask another",
    body: "Claude Code is told something. Codex, in a session of its own, knows it.",
    note: STAGED,
  },
  {
    file: "setup",
    label: "One line installs Nightbook, and the past sessions are already in it",
    heading: "It starts with your past",
    body: "One line installs it. Then it reads the logs that your agents already keep on your disk, so the first question can be about last month.",
    note: "The coffee shop and its sessions are made up, and the waiting is cut out.",
  },
  {
    file: "a-fact-changes",
    label: "A new fact takes the place of the old one",
    heading: "It knows what is true now",
    body: "Delivery moves from Tuesday to Thursday. The new note takes the place of the old one, and an agent can still say what it was before.",
    note: STAGED,
  },
] as const satisfies ReadonlyArray<Omit<Film, "version">>;
const films = FILMS.flatMap((film): Film[] => {
  const version = given(bench.films[film.file], `the film ${film.file}`);
  return version ? [{ ...film, version }] : [];
});
const [opening, ...otherFilms] = films;

/** A number from the benchmark file, or a mark in its place that nobody can overlook. */
function Num({
  of,
  name,
  children = number,
}: {
  of: number | null;
  name: string;
  children?: (n: number) => string;
}) {
  const value = given(of, name);
  return value === null ? <mark className="nb-missing">not measured yet</mark> : children(value);
}

const Small = ({ children }: { children: ReactNode }) => (
  <p className="feature-note vc-note">{children}</p>
);

function Facts({ facts }: { facts: ReadonlyArray<readonly [ReactNode, string]> }) {
  return (
    <Reveal as="dl" className="nb-facts">
      {facts.map(([value, what]) => (
        <div key={what}>
          <dt>{what}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </Reveal>
  );
}

function Hero() {
  return (
    <>
      <PageHero
        title="One memory for all your coding agents"
        lead="What you told Claude Code yesterday, Codex knows today, also on your other computer."
        pose="memory"
      >
        <div className="nb-install">
          <div className="nb-unix">
            <CodeBlock code={UNIX} />
          </div>
          <div className="nb-windows">
            <CodeBlock code={WINDOWS} />
          </div>
        </div>
        <PillLink href={repo} size="lg" external>
          Read the code
        </PillLink>
        <PillLink href="/docs/nightbook" variant="secondary" size="lg">
          Read the docs
        </PillLink>
      </PageHero>
      {opening && (
        <div className="container-wide">
          <DemoVideo
            folder="nightbook"
            file={opening.file}
            version={opening.version}
            label={opening.label}
          />
          <p className="feature-note mx-auto mt-6 max-w-[620px] text-center text-[16px] leading-relaxed text-muted">
            {opening.body} {opening.note}
          </p>
        </div>
      )}
    </>
  );
}

/** `scripts/nightbook-map.ts` draws it with Nightbook's own code. */
function SkyMap() {
  return (
    <Reveal className="mt-12">
      <div className="nb-map" data-nightbook-map>
        <div
          data-map-keys
          role="application"
          tabIndex={0}
          aria-label="A map of twelve made-up projects and their notes. Arrow keys move between them, Enter picks one."
        >
          <canvas aria-hidden />
        </div>
        <p data-said aria-live="polite">
          <strong>Large stars are projects, small ones are notes.</strong> The ones that glow wait
          for you: to approve them, or to say which of two is right.
        </p>
      </div>
    </Reveal>
  );
}

const LOG = [
  ["You", "Can the release go out on Friday?", true],
  ["Reasoning", "The user wants to release. Let me check the pipeline first and…", false],
  ["Tool call", "gh run list --workflow release.yml --limit 20", false],
  ["Tool output", "completed  success  Release 2.3.1  main  schedule  1h4m…", false],
  ["Agent", "Better not. It takes an hour, and nobody is here to stop it.", true],
  ["You", "Right. Never on a Friday then.", true],
] as const;

function Kept() {
  return (
    <Part
      id="kept"
      title="It keeps what was said"
      lead="What you typed and what the agent answered, word for word. Reasoning, tool calls and their output stay in the agent's own log."
    >
      <Reveal className="nb-log">
        <table>
          <caption className="sr-only">One session, and what Nightbook keeps of it</caption>
          <tbody>
            {LOG.map(([who, text, isKept]) => (
              <tr key={text} data-kept={isKept || undefined}>
                <th scope="row">{who}</th>
                <td>{text}</td>
                <td>{isKept ? "Kept" : "Left out"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
      <Facts
        facts={[
          [
            <Num key="share" of={study.conversationShare} name="study.conversationShare">
              {(n) => `${n}%`}
            </Num>,
            "of a log is conversation",
          ],
          [
            <Num key="only" of={study.onlyConversation} name="study.onlyConversation">
              {(n) => `${n}%`}
            </Num>,
            "of questions answered from the conversation alone",
          ],
          [
            <Num key="all" of={study.everything} name="study.everything">
              {(n) => `${n}%`}
            </Num>,
            "answered from the whole log, in as many tokens",
          ],
        ]}
      />
      <Text className="mt-12">
        <p>
          <strong>No language model runs when something is stored.</strong> So storing uses no
          tokens, and there is no summary that can leave out what you need later.
        </p>
        <p>
          <strong>Notes are the exception.</strong> An agent can save one sentence that will matter
          later, with the words of yours that it comes from. The note says “unconfirmed” until you
          approve it.
        </p>
      </Text>
    </Part>
  );
}

const measured = (name: string) => search.steps.find((step) => step.name === name)!.inAnswer;
const STEPS = [
  {
    name: "Words",
    does: "An index of every word finds names, error codes and file paths.",
    value: measured("words"),
  },
  {
    name: "Meaning",
    does: `A small model turns each passage of about ${limits.passageCharacters} characters into ${limits.dimensions} numbers. Passages that mean the same as the question come close to it, also in other words.`,
    value: measured("meaning"),
  },
  {
    name: "Reading",
    does: `A second small model reads the best ${limits.readByReranker} passages beside the question and puts them in order.`,
    value: measured("reranker"),
  },
];

function Finding() {
  const { passes, sure } = search.gate;
  return (
    <Part
      id="finding"
      tone="mist"
      title="How an answer is found"
      lead={`An answer has room for ${number(limits.answerTokens)} tokens. What counts is whether the right message is in it. Each step brings it in more often.`}
    >
      <Reveal as="ol" className="nb-steps">
        {STEPS.map((step) => (
          <li key={step.name}>
            <div>
              <h3>{step.name}</h3>
              <p>{step.does}</p>
            </div>
            <div className="nb-bar">
              <span>
                <i style={{ width: `${step.value}%` }} />
              </span>
              <strong>{step.value}%</strong>
            </div>
          </li>
        ))}
      </Reveal>
      <Small>
        How often the right message is in the answer, after each step. {search.questions} public
        questions in {search.sets} sets, measured in our lab with the program's models and rules.
        The settings were chosen on these questions. On {search.outside.questions} questions of
        LongMemEval-S, our outside check, the right session is among the first five for{" "}
        {search.outside.first5}%. <a href={source("bench/retrieval/RESULTS.md")}>Every table</a>
      </Small>

      <HardPart
        title="“Yes, but tag it first”"
        href={source("docs/PAPER.md#4-what-should-small-models-read")}
        link="What should small models read?"
        visual={
          <Code>
            <Dim>What you had asked</Dim>
            {"\nQ: Can I push the fix to main?\n\n"}
            <Dim>The passage</Dim>
            {"\nA: Yes, but tag it first."}
          </Code>
        }
      >
        <p>
          An agent's answer often means nothing without the question before it. So both models read
          the first {limits.questionCharacters} characters of what you had asked, and then the
          passage.
        </p>
        <p>
          Without them, the second model was no help: {measured("meaning")}% before it and{" "}
          {measured("reranker alone")}% after. With them it reaches{" "}
          <strong>{measured("reranker")}%</strong>.
        </p>
      </HardPart>

      <HardPart
        title="When there is nothing, it says so"
        href={source("bench/retrieval/RESULTS.md#5-nothing-relevant")}
        link="How the bar was set"
        visual={
          <Code>
            {'recall  "Which visa do I need for Japan?"\n\n'}
            <Dim>The whole answer</Dim>
            {"\nNothing relevant in 9,214 messages\nand 60 notes."}
          </Code>
        }
      >
        <p>
          If no passage is close enough to the question, the answer is one line. Of 100 questions
          about something that was never a subject, {100 - passes.foreign} end there, and all but{" "}
          {sure.foreign} of the others come with the warning “weak matches”.
        </p>
        <p>
          A known subject is harder. When the subject is there and the answer is not,{" "}
          <strong>{passes.near} of 100 still bring back passages</strong>. They are quotes with a
          date and a name, so the agent can see that they do not answer.
        </p>
      </HardPart>

      <HardPart
        title="When a fact changes, the old one steps back"
        href={source("docs/DESIGN.md#1-what-is-remembered")}
        link="What is remembered"
        visual={
          <Code>
            <Dim>Notes</Dim>
            {"\n[htse756n] Harbor Coffee's delivery day\nis "}
            <strong>Thursday</strong>
            {
              ". (online-store, 2026-12-27,\nunconfirmed, before: Harbor Coffee's\ndelivery day is Tuesday.)"
            }
          </Code>
        }
      >
        <p>
          A new note names the one it replaces. From then on an agent gets the new one, with the old
          one behind it. An agent cannot replace a note that you approved.
        </p>
        <p>
          Two computers can replace the same note while they are apart. Then both stay, marked as a
          conflict, until you say which is right.
        </p>
      </HardPart>
    </Part>
  );
}

const PLACE = [
  ["7c1e…/head", "2 KB", "09:14"],
  ["7c1e…/b04f…", "61 KB", "09:14"],
  ["e93a…/head", "2 KB", "08:52"],
  ["e93a…/1d7a…", "214 KB", "Monday"],
  ["roster/2", "3 KB", "Monday"],
] as const;

const Computer = ({ name, does }: { name: string; does: string }) => (
  <div className="nb-computer">
    <h3>{name}</h3>
    <p>“No releases on Fridays.”</p>
    <span>{does}</span>
  </div>
);

const SHARING_RULES = [
  {
    title: "Nobody writes your files",
    body: "Each computer writes only what it recorded itself, and reads the rest. So two computers can never overwrite each other.",
  },
  {
    title: "Three numbers let a computer in",
    body: "Both screens show the same three numbers, and you say so on both. If somebody in between had swapped a key, they would differ.",
  },
  {
    title: "24 words bring it back",
    body: "Write the recovery key down once. If all your computers are gone, a new one can read everything with it.",
  },
];

function Sharing() {
  const { github } = sharing;
  const seconds = (n: number) => `${n.toFixed(1)} s`;
  return (
    <Part
      id="sharing"
      title="Shared by your computers, closed to the place in between"
      lead="A private GitHub repository, a cloud folder, S3, or Tailscale straight from one to the other. Use several, and each covers for the others."
    >
      <Reveal className="nb-share">
        <Computer name="Your laptop" does="Encrypts it to the keys of your computers" />
        <div className="nb-place">
          <h3>What GitHub sees</h3>
          <table>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Size</th>
                <th scope="col">Written</th>
              </tr>
            </thead>
            <tbody>
              {PLACE.map(([name, size, written]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{size}</td>
                  <td>{written}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <span>Sizes, times, and that there are two computers</span>
        </div>
        <Computer name="Your desktop" does="Opens it with a key that never leaves it" />
      </Reveal>
      <StepList steps={SHARING_RULES} className="mt-16 lg:!grid-cols-3" />
      <Facts
        facts={[
          [
            `${sharing.sealedMb} MB`,
            `on GitHub for ${number(sharing.messages)} messages, ${sharing.textMb} MB of text`,
          ],
          [seconds(github.send), "to send a new note"],
          [seconds(github.receive), "to fetch it on the other computer"],
          [seconds(github.join), "until a new computer has everything"],
        ]}
      />
      <Small>
        The files above are an example. The times are from made-up messages in a private GitHub
        repository, with both computers played by one busy Mac.{" "}
        <a href={source("bench/sharing/RESULTS.md")}>The measurements</a> and{" "}
        <a href={source("docs/SHARING.md")}>the protocol</a>
      </Small>
    </Part>
  );
}

function Cost() {
  return (
    <Part
      id="cost"
      tone="mist"
      title="What it costs"
      lead="Agents ask when they need something. Nothing is added to your prompts, except notes you approved that hold everywhere."
    >
      <Facts
        facts={[
          [
            <Num key="session" of={cost.sessionTokens} name="cost.sessionTokens">
              {(n) => `~${number(n)}`}
            </Num>,
            `tokens in every session for the tools, and at most ${limits.standingTokens} for those notes`,
          ],
          [
            <Num key="answer" of={cost.answerTokens} name="cost.answerTokens" />,
            `tokens in a typical answer, and at most ${number(limits.answerTokens)} unless the agent asks for more`,
          ],
          [
            <Num key="time" of={cost.questionMs} name="cost.questionMs">
              {(n) => `${number(n)} ms`}
            </Num>,
            "for a question, on your own processor",
          ],
          [
            <Num key="disk" of={cost.sessionKb} name="cost.sessionKb">
              {(n) => `${number(n)} KB`}
            </Num>,
            "on your disk for a session",
          ],
        ]}
      />
    </Part>
  );
}

const SET_NAMES: Record<string, string> = {
  "funes-memory": "Long sessions",
  "sharegpt-en": "Short chats",
  "swe-chat-pt": "Portuguese",
};

function Benchmark() {
  const results = given(compare, "compare");
  return (
    <Part
      id="benchmark"
      title="The same questions to other memories"
      lead="Every tool got the same past sessions and was asked once, as an agent would. Did the words that answer the question come back?"
    >
      {results ? (
        <Reveal className="vc-panel vc-scroll mt-12">
          <table className="vc-table vc-results nb-compare">
            <thead>
              <tr>
                <td />
                {results.sets.map((set) => (
                  <th key={set} scope="col">
                    {SET_NAMES[set]}
                  </th>
                ))}
                <th scope="col">Tokens an answer</th>
                <th scope="col">Silent when it should be</th>
              </tr>
            </thead>
            <tbody>
              {results.tools.map((tool, i) => (
                <tr key={tool.name}>
                  <th scope="row" data-best={i === 0 || undefined}>
                    {tool.name}
                  </th>
                  {tool.found.map((found, set) => (
                    <td key={results.sets[set]} data-best={i === 0 || undefined}>
                      {found.once}%
                    </td>
                  ))}
                  <td data-best={i === 0 || undefined}>{number(tool.answerTokens)}</td>
                  <td data-best={i === 0 || undefined}>{tool.silent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Reveal>
      ) : (
        <p className="mt-12">
          <mark className="nb-missing">The comparison is not finished yet</mark>
        </p>
      )}
      <Small>
        We made this comparison, and Nightbook's search was tuned on these question sets. The other
        tools ran with their default settings. Some return pointers for the agent to open, which
        this table does not count. <a href={source("bench/compare/README.md")}>All tables</a>, with
        versions, intervals and how each tool was set up.
      </Small>
    </Part>
  );
}

const LIMITS = [
  [
    "Find what only a tool printed",
    "Tool output is left out. If the answer stood nowhere else, only the agent's own log has it.",
  ],
  [
    "Know that an answer was never given",
    "A question about a known subject can bring back passages that do not answer it.",
  ],
  [
    "Keep projects apart",
    "Every agent you connect can search the whole memory. Projects sort it, they do not wall it off.",
  ],
  [
    "Understand a session at once",
    `A new session is found by its words right away and by its meaning about a minute later. The first time takes longer: two models of ${limits.modelsMb} MB have to be downloaded, and all your sessions read.`,
  ],
  [
    "Promise better work",
    "We measured whether the right words come back. Whether the next task goes better, we have not measured.",
  ],
] as const;

const THREATS = [
  [
    "An old session holds a hostile sentence",
    "Results are marked as records of what was said, with who said it. That lowers the risk and does not remove it. Use an agent that asks before it acts.",
  ],
  [
    "An agent saves something wrong",
    "The note says “unconfirmed” until you approve it. An agent cannot hide or replace one that you approved.",
  ],
  [
    "You type a key into a chat",
    "Known kinds of keys and tokens are replaced before anything is stored. A password that looks like any other word is not found, but you can erase it.",
  ],
  [
    "The shared place changes a file, or shows an old one",
    "Every list of files is signed and counts up, so both are refused. News can be held back, and the window shows when each computer last wrote.",
  ],
  [
    "A website calls the program on your computer",
    "It listens on 127.0.0.1 only, refuses requests from other sites, and wants a token from a file that only you can read.",
  ],
] as const;

function Install() {
  return (
    <Part id="install" title="Install it">
      <div className="mt-12 max-w-[1000px]">
        <InstallSteps
          steps={[
            {
              id: "run",
              text: "Run the first line on a Mac with Apple silicon or on Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer), the second in PowerShell on Windows. It installs one program and asks which of your agents to connect.",
              code: [UNIX, WINDOWS],
            },
            {
              id: "restart",
              text: "Restart those agents, and ask one: “What did we work on last week?”",
            },
            {
              id: "second",
              text: "For a second computer, install it there too. Then run this on the first, and on the second the line it shows.",
              code: "nightbook share",
            },
          ]}
        />
        <Small>
          It reads the past sessions of Claude Code, Codex, Antigravity, Pi, OpenCode and Gemini
          CLI. Cursor can search and save, but its past is not read. Any other MCP client runs{" "}
          <code>nightbook mcp</code>. <code>nightbook uninstall</code> takes it out and leaves your
          memory in <code>~/.nightbook</code>. MIT-licensed.
        </Small>
      </div>
    </Part>
  );
}

function MemoryPageBody() {
  return (
    <>
      <Hero />
      {otherFilms.length > 0 && (
        <Section id="films" aria-labelledby="films-title">
          <h2 id="films-title" className="sr-only">
            More films
          </h2>
          <Films folder="nightbook" films={otherFilms} />
        </Section>
      )}
      <Part
        id="map"
        tone="mist"
        title="You can see all of it"
        lead="The window has a map of your projects and notes, a search, and every conversation behind them. This is that map, with the memory of somebody who does not exist."
      >
        <SkyMap />
      </Part>
      <Kept />
      <Finding />
      <Sharing />
      <Cost />
      <Benchmark />
      <Part id="limits" tone="mist" title="What it cannot do">
        <div className="mt-12 [&>dl]:!mx-0 [&>dl]:!max-w-none">
          <HairlineList rows={LIMITS} />
        </div>
      </Part>
      <Part id="security" tone="ink" title="It holds everything you said">
        <Text className="mt-8">
          <p>
            It stays on your computer until you share it, and then it leaves encrypted. This is what
            can still go wrong, and what we do about it.
          </p>
        </Text>
        <div className="mt-12">
          <Threats threats={THREATS} />
        </div>
        <Small>
          A program that runs as you can read the memory: it is not encrypted on your own disk.
          Erased text can stay for a while in backups and in what a git host keeps, encrypted.{" "}
          <a href={source("SECURITY.md")}>The security page</a>
        </Small>
      </Part>
      <Install />
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
