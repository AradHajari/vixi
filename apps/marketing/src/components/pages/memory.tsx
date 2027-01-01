import type { ReactNode } from "react";

import nightbook from "../../data/nightbook.json";
import { NIGHTBOOK_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { Reveal } from "../marketing";
import { DemoVideo } from "./demo-video";
import { FeatureEnd, FeatureHero, InstallSteps } from "./feature";
import { Part, Text } from "./tool-page";

const { compare, cost, versions } = nightbook;
const source = (path: string) => `${repo}/blob/main/${path}`;
const media = (file: keyof typeof versions) => `/nightbook/${file}?v=${versions[file]}`;

const RAW = repo.replace("https://github.com", "https://raw.githubusercontent.com");
const UNIX = `curl -fsSL ${RAW}/main/install.sh | sh`;
const WINDOWS = `irm ${RAW}/main/install.ps1 | iex`;

const Small = ({ children }: { children: ReactNode }) => (
  <p className="feature-note vc-note">{children}</p>
);

function Hero() {
  return (
    <FeatureHero
      title={<span className="nb-title">One map of what your coding agents know about you</span>}
      lead="With Nightbook, you tell Claude Code once that you use pnpm, and Codex knows it too."
      repo={repo}
      repoLabel="Read the code"
      docsHref="/docs/nightbook"
      installHref="#install"
    />
  );
}

/** `scripts/nightbook-window.ts` answers what it asks. */
const LiveMap = () => (
  <div className="container-wide">
    <div className="nb-window" data-nightbook-window>
      <iframe
        title="Nightbook with a made-up memory"
        data-src={media("window.html")}
        sandbox="allow-scripts allow-forms"
      />
      <noscript>This map needs JavaScript.</noscript>
    </div>
    <p className="nb-caption">
      You are in the middle, and your memories are at the tips. Press a topic to read them. This is
      the real window, with a made-up memory.
    </p>
  </div>
);

function Points({ points }: { points: ReadonlyArray<readonly [string, string]> }) {
  return (
    <ul className="nb-points">
      {points.map(([title, body], i) => (
        <Reveal as="li" key={title} index={i}>
          <h3>{title}</h3>
          <p>{body}</p>
        </Reveal>
      ))}
    </ul>
  );
}

/** In the README's table the best of a column is **bold**. */
const Cell = ({ text }: { text: string }) =>
  text.split("**").map((part, i) => (i % 2 ? <strong key={part}>{part}</strong> : part));

function Benchmark() {
  return (
    <Part
      id="benchmark"
      title="And if nothing was saved?"
      lead={`Then an agent can still find what was said in your past chats, word for word. We asked ${compare.questions} questions about long coding sessions, the same sessions for every tool, one call to its search. Does the answer hold the evidence?`}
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
          Funes finds more when an agent reads a long answer, Nightbook when it reads a short one,
          though against Funes with text only that difference is not clear. On short chats most
          tools are close together.
        </p>
        <p>
          We tuned Nightbook's search on these public questions and did not tune the others, so read
          this with care. <a href={source("bench/compare/README.md")}>The comparison</a> has two
          more sets, where Nightbook loses, and how everything was measured.
        </p>
      </Text>
    </Part>
  );
}

function MemoryPageBody() {
  return (
    <>
      <Hero />
      <LiveMap />
      <div className="container-wide nb-after-map">
        <Points
          points={[
            [
              "Only what was saved",
              "An agent saves one sentence at a time, and puts it where it belongs. You never have to look through old chats.",
            ],
            [
              "You decide what is true",
              "What an agent saved has a hollow dot until you say yes. An agent cannot hide or replace what you approved.",
            ],
            [
              "Few tokens",
              `An answer from your memories takes about ${cost.answerTokens} tokens and a third of a second, one from past chats more. Each chat begins with at most ${cost.startTokens}.`,
            ],
            ["Private", "One program on your computer. No account, no server, no API key."],
          ]}
        />
        <Small>
          The cost of an answer from your memories is the median of {cost.questions} questions to a
          real map of {cost.memories} memories.
        </Small>
      </div>
      <Part id="film" tone="mist" title="In a minute and a half">
        <div className="mt-12">
          <DemoVideo
            folder="nightbook"
            file="one-map"
            version={versions["one-map.mp4"]}
            label="A memory is saved, found, changed and approved on one map, which a second computer then has too"
          />
        </div>
        <Small>
          Played by Claude Opus 5.6 and GPT-6.3, with a made-up memory. Both computers were played
          on one Mac, sharing through a folder.{" "}
          <a href={source("films/README.md")}>How it was made</a>
        </Small>
      </Part>
      <Part
        id="card"
        title="You see what an agent used"
        lead="Apps that can show windows in a chat, such as T3 Code and Vixi, show a small branch of the map where an agent used or saved a memory."
      >
        <Reveal className="nb-card">
          <picture>
            <source
              media="(max-width: 719px)"
              srcSet={media("card-phone.png")}
              width={716}
              height={564}
            />
            <img
              src={media("card.png")}
              width={1360}
              height={476}
              loading="lazy"
              decoding="async"
              alt="A card in a chat: Claude used 4 memories, each at its place on the map"
            />
          </picture>
        </Reveal>
        <Text className="mt-10">
          <p>
            In other apps on macOS and Windows, a small window can show it for a few seconds. It
            never takes the focus, and it is off until you turn it on.
          </p>
        </Text>
      </Part>
      <Part
        id="sharing"
        tone="mist"
        title="On all your computers"
        lead="Over a private GitHub repository, a cloud folder or S3, which see only encrypted files, or over Tailscale, straight from one computer to the other. Several at once work too."
      >
        <Points
          points={[
            ["Pick a way", "On the first computer, open Settings\u00a0→\u00a0Computers."],
            [
              "Paste the code",
              "Install Nightbook on the second, choose “I have a code”, and paste the one that the first shows.",
            ],
            ["Compare three numbers", "Both show the same three. Say so on both, and that is all."],
          ]}
        />
        <Small>
          While you work, a memory is on the other computer within about a minute over GitHub, and
          within about 20 seconds over Tailscale (
          <a href={source("bench/sharing/RESULTS.md#between-two-real-computers")}>measured</a>). 24
          recovery words bring everything back after you lose all of them, if GitHub, a folder or a
          bucket has a copy.
        </Small>
      </Part>
      <Benchmark />
      <Part id="install" title="Install it">
        <div className="mt-12 max-w-[1000px]">
          <InstallSteps
            steps={[
              {
                id: "run",
                text: "Run the first line on a Mac with Apple silicon or on Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer), the second in PowerShell on Windows. It installs one program and asks which of your agents to connect.",
                code: [UNIX, WINDOWS],
                wraps: true,
              },
              {
                id: "tell",
                text: "Restart those agents, and tell one: “I use pnpm in every project. Remember that.”",
              },
              {
                id: "ask",
                text: "Ask another one which package manager you like. This shows it on the map:",
                code: "nightbook open",
              },
            ]}
          />
          <Small>
            For Claude Code, Codex, Antigravity, Pi, OpenCode, Gemini CLI, T3 Code, Cursor and every
            other MCP client. MIT-licensed. <a href="/docs/nightbook#good-to-know">Good to know</a>{" "}
            before you start: what it cannot do, and how to take it out.
          </Small>
        </div>
      </Part>
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
