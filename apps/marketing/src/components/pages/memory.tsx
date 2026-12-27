import type { ReactNode } from "react";

import { bench, given } from "../../lib/nightbook";
import { NIGHTBOOK_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { PillLink, Reveal, Section } from "../marketing";
import { DemoVideo } from "./demo-video";
import { CodeBlock, FeatureEnd, HairlineList, InstallSteps } from "./feature";
import { PageHero } from "./parts";
import { Code, Dim, HardPart, number, Part, Text } from "./tool-page";

const { compare, cost, limits, search, study } = bench;
const source = (path: string) => `${repo}/blob/main/${path}`;

const RAW = repo.replace("https://github.com", "https://raw.githubusercontent.com");
const UNIX = `curl -fsSL ${RAW}/main/install.sh | sh`;
const WINDOWS = `irm ${RAW}/main/install.ps1 | iex`;

const FILMS = [
  {
    file: "tell-one-ask-another",
    label: "Claude Code is told never to release on a Friday, and Codex knows it",
    heading: "Tell one, ask another",
    body: "",
  },
  {
    file: "setup",
    label: "One line installs Nightbook, and the past sessions are already in it",
    heading: "It starts with your past",
    body: "It reads the logs your agents already keep on your disk, so the first question can be about last month.",
  },
  {
    file: "a-fact-changes",
    label: "A new fact takes the place of the old one",
    heading: "It knows what is true now",
    body: "Delivery moves from Tuesday to Thursday. Agents get the new day, and can still say what it was before.",
  },
] as const;
const films = FILMS.flatMap((film) => {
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
            Works with Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Pi, Cursor and every
            other MCP client. The agents in the film and their words are real, the coffee shop is
            made up.
          </p>
        </div>
      )}
    </>
  );
}

function MoreFilms() {
  return (
    <Section id="films" aria-labelledby="films-title">
      <h2 id="films-title" className="sr-only">
        More films
      </h2>
      <div className="nb-films">
        {otherFilms.map((film) => (
          <figure key={film.file}>
            <DemoVideo
              folder="nightbook"
              file={film.file}
              version={film.version}
              label={film.label}
              sizes="(min-width: 1248px) 580px, (min-width: 900px) 46vw, calc(100vw - 32px)"
            />
            <figcaption>
              <h3>{film.heading}</h3>
              <p>{film.body}</p>
            </figcaption>
          </figure>
        ))}
      </div>
    </Section>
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
      lead="What you typed and what the agent answered, word for word. No language model sums it up, so storing uses no tokens and nothing is made up."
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
      <Text className="mt-12">
        <p>
          <strong>Is that enough?</strong> From what was said alone,{" "}
          <Num of={study.onlyConversation} name="study.onlyConversation" /> of 100 questions could
          be answered. From the whole log, in as many tokens, it was{" "}
          <Num of={study.everything} name="study.everything" />.
        </p>
        <p>
          <strong>Agents can also save a note:</strong> one sentence that will matter later. It says
          “unconfirmed” until you approve it, unless you turn on automatic approval.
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
    does: `A small model turns each passage of about ${limits.passageCharacters} characters into ${limits.dimensions} numbers. What means the same as the question comes close to it, also in other words.`,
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
      lead={`Three steps, all on your own computer. At the end, the right message is in the answer for ${measured("reranker")} of 100 questions, and the answer is at most ${number(limits.answerTokens)} tokens long.`}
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
        {search.questions} public questions, in our lab with the program's models and rules. The
        settings were chosen on these same questions. An outside check, LongMemEval-S, has the right
        session among the first five for {search.outside.first5}% of {search.outside.questions}{" "}
        questions. <a href={source("bench/retrieval/RESULTS.md")}>Every table</a>
      </Small>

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
          Of 100 questions about something that was never a subject, {100 - passes.foreign} get this
          one line. All but {sure.foreign} of the others get passages with the warning “weak
          matches”.
        </p>
      </HardPart>

      <h3 className="nb-cost">What it costs</h3>
      <Facts
        facts={[
          [
            <Num key="session" of={cost.sessionTokens} name="cost.sessionTokens">
              {(n) => `~${number(n)}`}
            </Num>,
            `tokens in every session, and at most ${limits.standingTokens} more for notes that hold everywhere`,
          ],
          [
            <Num key="answer" of={cost.answerTokens} name="cost.answerTokens" />,
            "tokens for a typical answer, only when an agent asks",
          ],
          [
            <Num key="time" of={cost.questionMs} name="cost.questionMs">
              {(n) => `${number(n)} ms`}
            </Num>,
            "for a question, on your own processor",
          ],
        ]}
      />
    </Part>
  );
}

const PLACE = [
  ["7c1e…/head", "4 KB", "09:14"],
  ["7c1e…/b04f…", "61 KB", "09:14"],
  ["e93a…/head", "4 KB", "08:52"],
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

function Sharing() {
  return (
    <Part
      id="sharing"
      title="Shared by your computers, closed to the place in between"
      lead="A private GitHub repository, a cloud folder, S3, or Tailscale straight from one to the other. Use several, and each covers for the others."
    >
      <Reveal className="nb-share">
        <Computer name="Your laptop" does="Encrypts it before it leaves" />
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
        <Computer name="Your desktop" does="Only your computers can open it" />
      </Reveal>
      <Text className="mt-12">
        <p>
          <strong>Three numbers let a computer in.</strong> Both screens show the same three, and
          you say so on both. If somebody in between had swapped a key, they would differ.
        </p>
      </Text>
      <Small>
        The files above are an example. <a href={source("docs/SHARING.md")}>The protocol</a>
      </Small>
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
        We made this comparison, and Nightbook's search was tuned on these question sets. The others
        ran with their default settings. Some answer with pointers for the agent to open, which this
        table does not count. <a href={source("bench/compare/README.md")}>All tables</a>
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
    `If the subject is known and the answer is not, ${search.gate.passes.near} of 100 questions still bring back passages. They are quotes with a date and a name, so the agent can see that they do not answer.`,
  ],
  ["Keep projects apart", "Every agent you connect can search the whole memory."],
  [
    "Catch every password",
    "Known kinds of keys, tokens and passwords are replaced before anything is stored. One that looks like any other word is not found, but you can erase it.",
  ],
  [
    "Make old text safe",
    "A session can hold a hostile sentence that an agent once read. Results are marked as records of what was said, which lowers the risk and does not remove it. Use an agent that asks before it acts.",
  ],
  [
    "Promise better work",
    "We measured whether the right words come back. Whether the next task goes better, we have not measured.",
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
              text: `Restart those agents, and ask one: “What did we work on last week?” For the first minutes it searches by words only, while two small models (${limits.modelsMb} MB) are downloaded and your sessions are read.`,
            },
            {
              id: "second",
              text: "For a second computer, install it there too. Then run this on the first, and on the second the line it shows.",
              code: "nightbook share",
            },
          ]}
        />
        <Small>
          Cursor can search and save, but its past sessions are not read.{" "}
          <code>nightbook uninstall</code> takes it out and leaves your memory in{" "}
          <code>~/.nightbook</code>. MIT-licensed.
        </Small>
      </div>
    </Part>
  );
}

function MemoryPageBody() {
  return (
    <>
      <Hero />
      {otherFilms.length > 0 && <MoreFilms />}
      <Part
        id="map"
        tone="mist"
        title="You can see all of it"
        lead="Your projects and notes are on a map, with every conversation behind them. This is the real one, with a made-up memory."
      >
        <SkyMap />
      </Part>
      <Kept />
      <Finding />
      <Sharing />
      <Benchmark />
      <Part id="limits" tone="mist" title="What it does not do">
        <div className="mt-12 [&>dl]:!mx-0 [&>dl]:!max-w-none">
          <HairlineList rows={LIMITS} />
        </div>
        <Small>
          On your own disk the memory is not encrypted, so a program that runs as you can read it.{" "}
          <a href={source("SECURITY.md")}>The security page</a>
        </Small>
      </Part>
      <Install />
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
