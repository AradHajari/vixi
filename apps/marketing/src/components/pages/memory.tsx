import type { ReactNode } from "react";

import { bench, given } from "../../lib/nightbook";
import { NIGHTBOOK_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { PillLink, Reveal, Section } from "../marketing";
import { DemoVideo } from "./demo-video";
import { CodeBlock, FeatureEnd, HairlineList, InstallSteps } from "./feature";
import { PageHero } from "./parts";
import { Code, Dim, HardPart, number, Part, Text } from "./tool-page";

const { compare, cost, limits, search, sharing, study } = bench;
const source = (path: string) => `${repo}/blob/main/${path}`;

const RAW = repo.replace("https://github.com", "https://raw.githubusercontent.com");
const UNIX = `curl -fsSL ${RAW}/main/install.sh | sh`;
const WINDOWS = `irm ${RAW}/main/install.ps1 | iex`;

interface Film {
  file: keyof typeof bench.films;
  /** What it shows, for those who cannot see it. */
  label: string;
  heading?: string;
  body?: string;
}

const OPENING: Film = {
  file: "tell-one-ask-another",
  label: "Claude Code is told never to release on a Friday, and Codex knows it",
};
const FILMS: Film[] = [
  {
    file: "setup",
    label: "One line installs Nightbook, and the past conversations are already in it",
    heading: "It starts with your past",
    body: "It reads the logs your agents already keep on your disk, so the first question can be about last month.",
  },
  {
    file: "a-fact-changes",
    label: "A new fact takes the place of the old one",
    heading: "It knows what is true now",
    body: "Delivery moves from Tuesday to Thursday. Agents get the new day, and can still say what it was before.",
  },
];
const TWO_COMPUTERS: Film = {
  file: "two-computers",
  label: "A second computer joins with a code and knows the same",
};
const SMALL_WINDOW: Film[] = [
  {
    file: "finds",
    label: "The small window shows what an agent found, and the notes near it",
    heading: "See what it finds",
    body: "What the agent found, and what is near it.",
  },
  {
    file: "approves-itself",
    label: "The small window shows a new note, and it is approved when nobody says anything",
    heading: "Say nothing",
    body: "With automatic approval, a new note is approved if you let it be.",
  },
  {
    file: "undo",
    label: "Undo is pressed in the small window, and the note waits for a yes",
    heading: "Or change your mind",
    body: "Undo, and the note waits for your yes.",
  },
];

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

function Play({ film, sizes }: { film: Film; sizes?: string }) {
  const version = given(bench.films[film.file], `the film ${film.file}`);
  if (!version) return <mark className="nb-missing">The film {film.file} is not there yet</mark>;
  return (
    <DemoVideo
      folder="nightbook"
      file={film.file}
      version={version}
      label={film.label}
      sizes={sizes}
    />
  );
}

function Hero() {
  return (
    <>
      <PageHero
        title="One memory for all your coding agents"
        lead="With Nightbook, Codex knows today what you told Claude Code yesterday, on all your computers."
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
      <div className="container-wide">
        <Play film={OPENING} />
        <p className="feature-note mx-auto mt-6 max-w-[620px] text-center text-[16px] leading-relaxed text-muted">
          Played by Claude Opus 5.6 and GPT-6.3. The coffee shop is made up. Nightbook works with
          Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Pi, Cursor and every other MCP
          client.
        </p>
      </div>
    </>
  );
}

function FilmRow({ films, sizes }: { films: readonly Film[]; sizes: string }) {
  return (
    <div className="nb-films" data-films={films.length}>
      {films.map((film) => (
        <figure key={film.file}>
          <Play film={film} sizes={sizes} />
          <figcaption>
            <h3>{film.heading}</h3>
            <p>{film.body}</p>
          </figcaption>
        </figure>
      ))}
    </div>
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
          aria-label="A map of twelve made-up projects and their notes. Arrow keys move between them, Enter opens one, Escape closes it."
        >
          <canvas aria-hidden />
        </div>
        <p data-said aria-live="polite">
          <strong>Large stars are projects and subjects, small ones are notes.</strong> Pick a large
          one to open it. The notes that glow wait for you.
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
          <strong>Is that enough?</strong> That stayed open. We asked {number(study.questions)}{" "}
          questions about {study.projects} public projects. What was said answered{" "}
          {study.onlyConversation}% of them. The whole log, in the same{" "}
          {number(limits.answerTokens)} tokens, answered {study.everything}%, or{" "}
          {study.everythingLessTools}% when tool output got at most half of the room. We wanted to
          be 95% sure that we lose less than {study.allowedLoss} points, but it could be{" "}
          {study.possibleLoss}. The study is exploratory.{" "}
          <a href={source("docs/PAPER.md#5-is-what-was-said-enough")}>The paper</a>
        </p>
        <p>
          <strong>What was said takes {study.space}% of the space</strong> that an index of the
          whole log needs.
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
  const { foreign, program } = search;
  return (
    <Part
      id="finding"
      tone="mist"
      title="How an answer is found"
      lead={`Three steps, all on your own computer. Each one brings the right message into more of the answers, which are about ${number(limits.answerTokens)} tokens long.`}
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
        {search.questions} public questions, in our lab. The settings were chosen on these same
        questions. The finished program reaches {program}%, because it counts everything it adds to
        an answer. <a href={source("bench/retrieval/RESULTS.md")}>Every table</a>
      </Small>

      <HardPart
        title="When it is not sure, it says so"
        href={source("bench/retrieval/RESULTS.md#8-the-bar-again")}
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
          Of 100 questions about something that was never a subject, {100 - foreign.shown} get this
          one line. Nearly all others get passages under a warning: “Weak matches: they may not
          answer this.” Only {foreign.unmarked} come without it.
        </p>
      </HardPart>

      <h3 className="nb-cost">What it costs</h3>
      <Facts
        facts={[
          [
            `~${number(cost.sessionTokens)}`,
            `tokens in every session, and at most ${limits.standingTokens} more for notes you approved that hold everywhere`,
          ],
          [`~${number(limits.answerTokens)}`, "tokens for an answer, only when an agent asks"],
          [
            "< 0.5 s",
            "typically for a question on a MacBook Air, and a little over a second for the first one",
          ],
          [`~${cost.diskMb} MB`, "on your disk for 10,000 messages"],
        ]}
      />
      <Small>
        On a Mac it needs {cost.mac.restMb} MB of memory at rest, about {cost.mac.workMb} MB while
        it searches and for five minutes after, and {cost.mac.peakGb} GB for a moment while its
        models load. On Linux it is {cost.linux.restMb} MB at rest and about {cost.linux.workMb} MB
        after a search.
      </Small>
    </Part>
  );
}

/** An example. Both folders hold the whole memory, so the same records have the same name in both. */
const PLACE = [
  ["7c1e…/b04f…", "214 KB", "Monday"],
  ["7c1e…/5a2e…", "3 KB", "09:14"],
  ["7c1e…/roster…", "3 KB", "Monday"],
  ["e93a…/b04f…", "214 KB", "Monday"],
  ["e93a…/5a2e…", "3 KB", "09:15"],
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
          <span>Sizes, times, when something is erased, and that there are two computers</span>
        </div>
        <Computer name="Your desktop" does="Opens it with keys that only your computers have" />
      </Reveal>
      <div className="mt-12">
        <Play film={TWO_COMPUTERS} />
      </div>
      <Small>
        Played by Claude Opus 5.6. The film types the words. Both computers were played on one Mac,
        sharing through a folder. The coffee shop is made up.
      </Small>
      <Facts
        facts={[
          [
            `${sharing.github.middle} s`,
            `until a new note is on the other computer over GitHub (${sharing.github.least} to ${sharing.github.most} s)`,
          ],
          [
            `${sharing.tailscale.middle} s`,
            `over Tailscale (${sharing.tailscale.least} to ${sharing.tailscale.most} s)`,
          ],
          [
            `${sharing.leaves} s`,
            "until everything from a computer that just joined is on the first one",
          ],
        ]}
      />
      <Text className="mt-12">
        <p>
          <strong>Each computer has a folder of its own there.</strong> It holds the whole memory,
          and only that computer writes in it. So an old copy or a broken computer cannot make the
          others forget.
        </p>
        <p>
          <strong>Three numbers let a computer in.</strong> Both screens show the same three, and
          you say so on both. If somebody in between had swapped a key, they would differ.
        </p>
        <p>
          <strong>24 words bring it all back</strong> if you lose every computer. Keep them like the
          key to your home: whoever has them and gets at the files can read them too.
        </p>
      </Text>
      <Small>
        The files above are an example. {sharing.github.middle} s and {sharing.tailscale.middle} s
        are medians, {sharing.leaves} s was measured once, all with a MacBook Air and a MacBook Pro
        in one home. <a href={source("bench/sharing/RESULTS.md")}>The measurements</a> and{" "}
        <a href={source("docs/SHARING.md")}>the protocol</a>
      </Small>
    </Part>
  );
}

/** In the README's table the best of a column is **bold**. */
const Cell = ({ text }: { text: string }) =>
  text.split("**").map((part, i) => (i % 2 ? <strong key={part}>{part}</strong> : part));

function Benchmark() {
  return (
    <Part
      id="benchmark"
      title="The same questions to other memories"
      lead={`${compare.questions} questions about long coding sessions, the same sessions for every tool, one call to its search as an agent would make it. Does the answer hold the evidence?`}
    >
      <Reveal className="vc-panel vc-scroll mt-12">
        <table className="vc-table nb-compare">
          <thead>
            <tr>
              <td />
              {compare.heads.map((head) => (
                <th key={head} scope="col">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {compare.tools.map(([name, ...cells]) => (
              <tr key={name}>
                <th scope="row">
                  <Cell text={name!} />
                </th>
                {cells.map((cell, i) => (
                  <td key={compare.heads[i]}>
                    <Cell text={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
      <Text className="mt-12">
        <p>
          <strong>Funes finds more when an agent reads a long answer,</strong> Nightbook when it
          reads a short one, though against Funes with text only that difference is not clear. On
          short chats most tools are close together.
        </p>
        <p>
          We made this comparison. We tuned Nightbook's search on these public questions and did not
          tune the others, so read it with care.{" "}
          <a href={source("bench/compare/README.md")}>The comparison</a> has two more sets, where
          Nightbook loses, and how everything was measured.
        </p>
      </Text>
    </Part>
  );
}

const LIMITS = [
  [
    "Find what only a tool printed",
    `Tool output is left out. Where the answer stood nowhere else, what was said answered ${study.onlyInTools.onlyConversation}% of the questions in our study, and the whole log ${study.onlyInTools.everything}%. An agent that may read files can still look into its own logs.`,
  ],
  [
    "Know that an answer was never given",
    `If the subject is known and the answer is not, ${search.near.shown} of 100 questions still bring back passages, ${search.near.unmarked} of them without a warning. They are quotes with a date and a name, so the agent can see that they do not answer.`,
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
    "We measured whether the right words come back, and whether they answer a question. Whether the next task goes better, we have not measured.",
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
      <Section id="films" aria-labelledby="films-title">
        <h2 id="films-title" className="sr-only">
          More films
        </h2>
        <FilmRow
          films={FILMS}
          sizes="(min-width: 1248px) 580px, (min-width: 900px) 46vw, calc(100vw - 32px)"
        />
        <Small>The second one is played by Claude Opus 5.6. The coffee shop is made up.</Small>
      </Section>
      <Part
        id="map"
        tone="mist"
        title="You can see all of it"
        lead="Your projects and notes are on a map, with every conversation behind them. This is the real one, with a made-up memory."
      >
        <SkyMap />
      </Part>
      <Part
        id="small-window"
        title="And a small window while you work"
        lead="It shows for a few seconds what an agent saved or found, in any app, and never takes the focus. It is there on macOS and Windows, and off until you turn it on."
      >
        <div className="mt-12">
          <FilmRow
            films={SMALL_WINDOW}
            sizes="(min-width: 1248px) 380px, (min-width: 900px) 31vw, calc(100vw - 32px)"
          />
        </div>
        <Small>
          Recordings of a real screen, played by Claude Opus 5.6. A script types and points. The
          coffee shop is made up.
        </Small>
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
