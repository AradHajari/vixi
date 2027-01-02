import type { ReactNode } from "react";

import data from "../../data/vixi-memory.json";
import { VIXI_MEMORY_REPOSITORY_URL as repo } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { Eyebrow, PillLink, Reveal } from "../marketing";
import { DemoVideo } from "./demo-video";
import { FeatureEnd, HairlineList, InstallSteps } from "./feature";
import { Part, Text } from "./tool-page";

const { compare, cost, finds, shows, sizes, versions } = data;
const source = (path: string) => `${repo}/blob/main/${path}`;
const media = (file: keyof typeof versions) => `/vixi-memory/${file}?v=${versions[file]}`;

const RAW = repo.replace("https://github.com", "https://raw.githubusercontent.com");
const UNIX = `curl -fsSL ${RAW}/main/install.sh | sh`;
const WINDOWS = `irm ${RAW}/main/install.ps1 | iex`;

const Small = ({ children }: { children: ReactNode }) => (
  <p className="feature-note vc-note">{children}</p>
);

const APPS = [
  ["Claude", "Anthropic"],
  ["ChatGPT, Codex", "OpenAI"],
  ["Gemini CLI", "Google"],
  ["T3 Code", "every AI it runs"],
  ["Cursor, Vixi", "and more"],
] as const;
const DEVICES = ["Mac", "Windows", "Linux"] as const;

/** From the dot of each name to the middle, or from the middle to the dots. */
function Branches({ names, out = false }: { names: number; out?: boolean }) {
  return (
    <svg className="vm-branches" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
      {Array.from({ length: names }, (_, i) => {
        const y = ((i + 0.5) * 100) / names;
        const path = out ? `M0 50C50 50 50 ${y} 100 ${y}` : `M0 ${y}C50 ${y} 50 50 100 50`;
        return <path key={y} d={path} />;
      })}
    </svg>
  );
}

/** Which apps and devices share the one memory, as a small map. */
const Shared = () => (
  <div className="vm-shared animate-rise">
    <div className="vm-side">
      <p id="ai-apps">AI apps</p>
      <ul aria-labelledby="ai-apps">
        {APPS.map(([name, provider]) => (
          <li key={name}>
            <strong>{name}</strong>
            <span>{provider}</span>
          </li>
        ))}
      </ul>
    </div>
    <Branches names={APPS.length} />
    <p className="vm-one">
      <span>One memory</span>
    </p>
    <Branches names={DEVICES.length} out />
    <div className="vm-side">
      <p id="computers">Computers</p>
      <ul aria-labelledby="computers">
        {DEVICES.map((name) => (
          <li key={name}>
            <strong>{name}</strong>
          </li>
        ))}
      </ul>
    </div>
    <p className="vm-where">
      For desktop apps and terminals, not the websites claude.ai and chatgpt.com
    </p>
  </div>
);

const Hero = () => (
  <section className="relative overflow-hidden bg-paper">
    <div className="container-wide vm-hero">
      <div className="animate-rise vm-words">
        <Eyebrow className="vm-name">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M6.3 7.3l4.5 9.2M17.9 7l-4.6 9.4" />
            <circle cx="5" cy="5" r="2.4" />
            <circle cx="12" cy="19" r="2.4" />
            <circle cx="19" cy="5" r="1.7" />
          </svg>
          Vixi Memory
        </Eyebrow>
        <h1 className="display-1 text-balance">
          Open-source memory, shared across your AI providers and devices
        </h1>
        <p className="lead text-pretty">
          Tell Claude something once, and Codex and Gemini know it too, also on your other computer.
        </p>
      </div>
      <Shared />
      <div className="animate-rise vm-buttons">
        <PillLink href="#install" size="lg">
          Install it
        </PillLink>
        <PillLink href={repo} variant="secondary" size="lg" external>
          Read the code
        </PillLink>
        <PillLink href="/docs/vixi-memory" variant="secondary" size="lg">
          Read the docs
        </PillLink>
      </div>
    </div>
  </section>
);

/** `scripts/vixi-memory-window.ts` answers what it asks. */
const LiveMap = () => (
  <div className="container-wide vm-map">
    <div className="vm-window" data-vixi-memory-window>
      <iframe
        title="Vixi Memory with a made-up memory"
        data-src={media("window.html")}
        sandbox="allow-scripts allow-forms"
      />
      <noscript>This map needs JavaScript.</noscript>
    </div>
    <p className="vm-caption">
      One map of what your AI knows about you. You are in the middle, and your memories are at the
      tips. Press a topic to read them. This is the real window, with a made-up memory.
    </p>
  </div>
);

function Points({ points }: { points: ReadonlyArray<readonly [title: string, body: ReactNode]> }) {
  return (
    <ul className="vm-points">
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
      title="How well it finds what nobody saved"
      lead={`If nothing is saved about a question, your AI can search your past chats. We measured that on long coding sessions: ${compare.questions} questions, the same for every tool, one search each. Does the answer hold the evidence?`}
    >
      <Reveal className="vc-panel vc-scroll mt-12">
        <table className="vc-table vm-compare">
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
          Funes finds more when an AI reads a long answer, Vixi Memory when it reads a short one,
          though against Funes with text only that difference is not clear. On short chats most
          tools are close together.
        </p>
        <p>
          We tuned the search of Vixi Memory on these public questions and did not tune the others,
          so read this with care. <a href={source("bench/compare/README.md")}>The comparison</a> has
          two more sets, where Vixi Memory loses, and how everything was measured.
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
      <Part
        id="film"
        tone="mist"
        title="Tell one, ask another"
        lead="You tell Claude: “Free shipping starts at 50 euros. Remember that.” You ask Codex, and it knows. You tell Codex that it is 80 now. Claude tidies up what got messy, and your other computer has all of it too."
      >
        <div className="mt-12">
          <DemoVideo
            folder="vixi-memory"
            file="one-map"
            version={versions["one-map.mp4"]}
            label={shows.film}
          />
        </div>
        <Small>
          Played by Claude Opus 5.6 and GPT-6.3, with a made-up memory. Both computers were played
          on one Mac, sharing through a folder.{" "}
          <a href={source("films/README.md")}>How it was made</a>
        </Small>
      </Part>
      <Part
        id="you-decide"
        title="You decide what is true"
        lead="Your AI adds, edits, moves and tidies what it knows by itself, and puts each memory where it fits. You see all of it."
      >
        <Points
          points={[
            [
              "One button undoes it",
              "Under each change is Undo, which takes it back, and View map, which shows the map before and after. You can also edit, move or forget anything yourself.",
            ],
            [
              "What no AI may miss",
              `An allergy, for example, belongs in Me › Must know. What you approved there, or said in your own words, comes with every answer, up to ${finds.mustKnow} memories. No AI can change what you approved there.`,
            ],
            [
              "See it in the chat",
              "In T3 Code and Vixi, chats with Claude and Codex show what was used or changed. For other apps, a small window on a Mac or Windows can show the same. Say “Show me my memory” for the whole map, in the chat or in your browser.",
            ],
          ]}
        />
        <Reveal className="vm-card">
          <picture>
            <source
              media="(max-width: 719px)"
              srcSet={media("card-phone.png")}
              {...sizes["card-phone.png"]}
            />
            <img
              src={media("card.png")}
              {...sizes["card.png"]}
              loading="lazy"
              decoding="async"
              alt={shows.card}
            />
          </picture>
        </Reveal>
        <Small>
          Ask “What should I cook tonight?”, and your AI learns that you are vegetarian, though you
          did not name it. In a test with two made-up people, the searches that Claude wrote found{" "}
          {finds.mattering.join(" of ")} memories that mattered (
          <a href={source("bench/retrieval/RESULTS.md#10-what-matters-without-being-asked-for")}>
            how we tested
          </a>
          ).
        </Small>
      </Part>
      <Part
        id="private"
        tone="mist"
        title="Yours, on your own computers"
        lead="No account, no server, no API key."
      >
        <Points
          points={[
            [
              "Open source",
              <>
                MIT-licensed. Anyone can <a href={repo}>read the code</a> and check what it does.
              </>,
            ],
            [
              "Encrypted between computers",
              "They share over a private GitHub repository, a cloud folder or S3, which see only encrypted files, or straight over Tailscale.",
            ],
            [
              "What an AI app gets",
              `When it looks something up, it gets ${finds.atOnce} memories or more, and most of them may not matter for it. What is in Must know comes too. All of it goes to its provider, like the rest of your chat.`,
            ],
          ]}
        />
        <Small>
          To add a computer, paste the code that the first one shows. While you work, a memory is on
          the other computer within about a minute over GitHub, and within about 20 seconds over
          Tailscale (
          <a href={source("bench/sharing/RESULTS.md#between-two-real-computers")}>measured</a>).{" "}
          <a href="/docs/vixi-memory-sharing">How sharing works</a>
        </Small>
      </Part>
      <Part id="install" title="Install it">
        <div className="mt-12 max-w-[1000px]">
          <InstallSteps
            steps={[
              {
                id: "run",
                text: "Open Terminal, or PowerShell on Windows, paste your line and press Enter. Or ask your AI to do it. Setup asks which of your AI apps to connect, and then opens the map.",
                code: { "Mac and Linux": UNIX, "Windows (PowerShell)": WINDOWS },
                wraps: true,
              },
              {
                id: "tell",
                text: "Restart those apps, and tell one: “I’m vegetarian. Remember that.”",
              },
              {
                id: "ask",
                text: "Ask another one: “What should I cook tonight?” Later, this opens the map again:",
                code: "vixi-memory open",
              },
            ]}
          />
        </div>
      </Part>
      <Part id="good-to-know" tone="mist" title="Good to know">
        <div className="mt-12">
          <HairlineList
            rows={[
              [
                "Which apps",
                <>
                  The desktop apps of ChatGPT and Claude, Codex, Claude Code, Gemini CLI, Cursor,
                  Antigravity, OpenCode, Pi, and every other app that can start a program on your
                  computer (MCP). ChatGPT{" "}
                  <a href="https://learn.chatgpt.com/docs/extend/mcp">shares Codex’s settings</a>.
                </>,
              ],
              [
                "In T3 Code and Vixi",
                "Every AI that they run shares the memory. If Antigravity inside T3 Code does not have it, add it under Settings → Tools.",
              ],
              [
                "Not on websites and phones",
                "The websites and phone apps of ChatGPT, Claude and Gemini cannot start a program, so they cannot use it.",
              ],
              [
                "Which computers",
                "A Mac with Apple silicon, Windows, or Linux (Ubuntu 24.04, Debian 13, Fedora 40 or newer).",
              ],
              [
                "Few tokens",
                `An answer from your memories takes about ${cost.answerTokens} tokens and a third of a second. Each chat begins with an outline of at most ${cost.startTokens}, or about ${cost.startWithTools.toLocaleString("en")} with the descriptions of the tools.`,
              ],
              [
                "Where your memory is",
                "In the folder .vixi/memory in your home folder. On Windows, one from version 0.2 stays in its old folder.",
              ],
              ["Update it", "Run the same line again on each computer, then restart your AI apps."],
              [
                "Take it out again",
                "With “vixi-memory uninstall”. Your memory stays until you delete its folder.",
              ],
            ]}
          />
        </div>
      </Part>
      <Benchmark />
      <FeatureEnd current="memory" />
    </>
  );
}

export const MemoryPage = withPageI18n(MemoryPageBody);
