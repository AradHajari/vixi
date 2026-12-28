import { Fragment } from "react";

import bench from "../../data/vixi-computer-bench.json";
import { VIXI_COMPUTER_REPOSITORY_URL as repo } from "../../lib/site";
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

type System = keyof typeof bench.systems;
interface Facts {
  trials: number;
  passed: number;
  seconds: number;
  toolSeconds: number;
  calls: number;
  tokens: number;
  cost: number;
  switched: number;
  away: number;
  sent: number;
  landed: number;
}
const all = bench.all as Record<System, Facts>;
const typing = bench.typing as Record<System, Facts>;

const VIXI: System = "vixi";
const CUA: System = "cua";
const PEEKABOO: System = "peekaboo";
const systems = [VIXI, CUA, PEEKABOO] as const;
const everySystem = Object.keys(bench.systems) as System[];
const names: Record<System, string> = {
  vixi: "Vixi Computer Use",
  cua: "cua-driver",
  "cua-full": "cua-driver, full tool list",
  peekaboo: "Peekaboo",
};
const short = (s: System) => (s === CUA ? "cua-driver" : names[s]);

const wholeSeconds = (n: number) => `${Math.round(n)} s`;
const dollars = (n: number) => `$${n.toFixed(2)}`;
const rounded = (tokens: number) => `${Math.round(tokens / 1000)}k`;
const summary = [
  {
    label: `Tasks finished, of ${all[VIXI].trials}`,
    value: (s: System) => all[s].passed,
    show: number,
    more: true,
  },
  { label: "Seconds for a task", value: (s: System) => all[s].seconds, show: wholeSeconds },
  { label: "Calls the model has to make", value: (s: System) => all[s].calls, show: number },
  {
    label: "Tokens the model reads and writes",
    value: (s: System) => all[s].tokens,
    show: rounded,
  },
  { label: "API cost of a task", value: (s: System) => all[s].cost, show: dollars },
  {
    label: `Tasks in which another window came to the front, of ${all[VIXI].trials}`,
    value: (s: System) => all[s].switched,
    show: number,
  },
  {
    label: "Time your window was not in front, all tasks",
    value: (s: System) => all[s].away / 1000,
    show: wholeSeconds,
  },
  {
    label: `Tasks finished while somebody types without a pause, of ${typing[VIXI].trials}`,
    value: (s: System) => typing[s].passed,
    show: number,
    more: true,
  },
  {
    label: "What they type that never arrives",
    value: (s: System) => (1 - typing[s].landed / typing[s].sent) * 100,
    show: (percent: number) => `${percent.toFixed(percent < 1 ? 1 : 0)}%`,
  },
].map((row) => summaryRow(systems, { ...row, value: (s) => row.value(s as System) }));

const demos: Film[] = [
  {
    file: "sheet",
    version: "2.0.0",
    label: "A report and a whiteboard, one spreadsheet, done by Gemini Helium",
    heading: "A report and a whiteboard, one spreadsheet",
    body: "Gemini Helium reads the sales from a PDF and the costs from a photo of a whiteboard, and types them into LibreOffice Calc. It adds the formulas for revenue, profit and margin, sorts and formats the table, puts a titled chart below it and saves the file. The three files and the notes being typed are all on the screen.",
    note: "Done by Gemini Helium. The video plays at original speed.",
    facts: [
      ["27", "tool calls"],
      ["55", "steps, in 22 batches"],
      ["$0.46", "for 1.74M tokens"],
    ],
  },
  {
    file: "housing",
    version: "2.0.0",
    label: "A bearing housing, from its drawing, done by Claude Sonnet 5.6",
    heading: "A bearing housing, from its drawing",
    body: "Claude Sonnet 5.6 reads the dimensions from a drawing and models the part in Blender: a plate with a boss, a bearing seat and bore, holes, ribs and bolts, then materials, a camera and the final picture. Blender tells macOS nothing about its windows, so all of it goes by pictures. A script compared the saved file with the drawing, and all 18 checks passed.",
    note: "Done by Claude Sonnet 5.6, without scripts inside Blender. The video plays at original speed. We made the drawing for this demo.",
    facts: [
      ["88", "tool calls"],
      ["671", "steps, in 80 batches"],
      ["$2.31", "for 9.97M tokens"],
    ],
  },
  {
    file: "painting",
    version: "2.0.0",
    label: "The Starry Night, by hand, done by Gemini Helium",
    heading: "The Starry Night, by hand",
    body: "Gemini Helium looks at Van Gogh's painting in Preview and paints it in Krita, from the sky to the village. Each stroke is one press, the whole curve and one release, as with a hand on the mouse. It types its colours as numbers and changes the size of the brush as it goes.",
    note: "Done by Gemini Helium. The video plays at original speed.",
    facts: [
      ["682", "brush strokes"],
      ["29", "tool calls"],
      ["$0.86", "for 2.80M tokens"],
    ],
  },
];

const live: Film[] = [
  {
    file: "live-mac",
    version: "2.1.0",
    width: 1920,
    height: 1080,
    label: "The live preview and the floating window on a Mac",
    heading: "On a Mac",
    body: "The agent reads a party list in TextEdit, puts one thing after the other in a shop's basket and writes each price on the list. One card in the chat shows both, and says what the agent is doing. Look away, and a small floating window comes along. Then the user takes over, adds a line of their own, and hands the list back.",
    note: "Real work by Claude Sonnet 5.6 in T3 Code. Waiting is cut out, and some scenes run up to 1.9 times as fast. We made the shop and the list for this demo.",
    facts: [
      ["17–100 ms", "from the window to the chat"],
      ["23", "tool calls, in 56 seconds"],
      ["2", "windows in one card"],
    ],
  },
  {
    file: "live-windows",
    version: "2.1.0",
    width: 1920,
    height: 1080,
    label: "The live preview and the floating window on Windows",
    heading: "On Windows",
    body: "The agent shows three stops on the coast in a trip planner, also while another window covers it. Look away, and a small floating window has the picture. One click on it opens the real window. Then the user takes over, writes a note and hands the window back, and the agent pins the stop for the evening.",
    note: "Real work by GPT-6.3 Astra in T3 Code. Waiting is cut out, and the typing at the start is faster. We made both apps for this demo, and a script played the user's part.",
    facts: [
      ["0.1 s", "from the window to the chat"],
      ["4", "clicks, all in the background"],
      ["0", "pictures while you have the window"],
    ],
  },
];

const liveRules = [
  [
    "What you see is the window.",
    "Your computer draws the picture, with the window's menus, its dialogs and Vixi's border, cursor and bar in it. An app behind yours looks the same as one in front.",
  ],
  [
    "Private is private.",
    "Take over, press Stop or open a protected app, and the picture goes from the chat. It returns once Vixi goes on.",
  ],
  [
    "It follows you.",
    "When you see neither the chat nor the window, a small floating window has the picture. Click it to bring the real one to the front, or close it for this reply.",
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
    name: "cli.mjs mcp, one per session",
    file: "src/mcpServer.ts, tools.ts",
    does: "Speaks MCP, checks every argument, and brings you the questions that need your answer.",
    why: "It ends with the session, so it owns nothing that others need. It starts the next layer without the agent's API keys.",
    link: "One line of JSON per message over a local socket or named pipe",
  },
  {
    name: "cli.mjs serve, one per user",
    file: "src/desk.ts, steps.ts, reader.ts",
    does: "Decides which agent has which window, what needs your approval, how a step is sent and what the agent gets back.",
    why: "Agents on the same computer can work in separate windows. Every rule sits in one place that no agent can go around.",
    link: "The daemon coordinates the driver, the desktop helper and the overlay",
  },
  {
    name: "The desktop helper and driver",
    file: "native/app, native/platform, native/linux, cua-driver",
    does: "The driver reads and operates windows. The desktop helper checks whether the screen is locked, whether a field is private and whether another window covers the target.",
    why: "Each platform uses its own helper: Vixi Computer Use.app on macOS, vixi-helper.exe on Windows and a persistent vixi_linux_helper.py process on Linux.",
  },
  {
    name: "The overlay",
    file: "native/overlay, native/platform/windows-overlay, native/linux",
    does: "Draws the glowing red border, animated labelled cursor and Take over / Stop bar without activating the agent's window. It uses AppKit/Swift on macOS, Direct2D/DirectWrite on Windows and GTK3/Cairo on Linux.",
    why: "It has no permissions and sends no input. If it crashes, the work goes on without it.",
  },
];

const read = bench.reads[0]!;
const outline = (s: System) => read.text[s].trim();

const tokenChoices = [
  [
    "Steps answer with what changed.",
    "After its steps an agent gets the lines that are new, different or gone, and all of a dialog that opened. There is hardly ever a reason to read the window again.",
  ],
  [
    "Pictures only where they help.",
    "Text is enough for most windows. A picture comes when the agent asks for one, or when the app says nothing about its window.",
  ],
  [
    "Handles outlive changes.",
    "The Save button stays e12 until it is gone, whatever happens around it. An agent can plan several calls from one look.",
  ],
  [
    "Batches remove whole requests.",
    "One call runs up to 50 steps, in several windows, and goes on in the dialogs they open. That saves the most, because each request sends everything before it again.",
  ],
  [
    `The tool list is ${number(bench.schema.vixi.tokens)} tokens.`,
    `It is part of every request. cua-driver's is ${number(bench.schema.cua.tokens)}, or ${number(bench.schema["cua-full"].tokens)} with all of its tools, and Peekaboo's ${number(bench.schema.peekaboo.tokens)}.`,
  ],
] as const;

const laneTask = bench.tasks[0]!;
const lanes = systems.map((s) => ({
  name: short(s),
  calls: Math.round((laneTask.results as Record<System, Facts>)[s].calls),
}));

const waits = [
  [
    "A step in a window that you can see",
    "0.26 to 0.45 s",
    "The cursor goes there first, so you can follow what happens.",
  ],
  ["A step in a window that is covered or minimized", "none", "There is nobody to show it to."],
  [
    "A step whose target is not there yet",
    "up to 1.5 s",
    "A dialog may still be opening. The step goes on the moment it can.",
  ],
  [
    "A step that only works in the front window",
    "until you pause",
    "A few apps ignore input from the background. Vixi waits until you have been still for 1.5 s, and gives you your window back.",
  ],
] as const;

// The curve that an agent asks for, and the straight pieces that a drag from point to point makes of it.
const points = [
  [20, 150],
  [55, 60],
  [100, 100],
  [145, 140],
  [180, 40],
] as const;
const smooth = points
  .slice(1)
  .map(([x, y], i) => {
    const [before, from, after] = [
      points[i - 1] ?? points[i]!,
      points[i]!,
      points[i + 2] ?? [x, y],
    ];
    const a = [from[0] + (x - before[0]) / 6, from[1] + (y - before[1]) / 6];
    const b = [x - (after[0] - from[0]) / 6, y - (after[1] - from[1]) / 6];
    return `C${[...a, ...b, x, y].map((v) => v.toFixed(1)).join(" ")}`;
  })
  .join("");
const strokes = [
  {
    label: "Drags from point to point: four lines",
    path: `M${points.map((p) => p.join(" ")).join("L")}`,
  },
  { label: "Vixi's pen: one press, one curve", path: `M${points[0].join(" ")}${smooth}` },
];

const threats = [
  [
    "An agent wants to open your password manager",
    "Password managers and the system's own prompts are not in the list of windows, and every tool refuses them. Vixi checks the app’s system identity.",
  ],
  [
    "Text is about to land in a password field",
    "Vixi checks the target field before typing. If a password field has focus, the step stops and Vixi hands the window back to you.",
  ],
  [
    "The desktop is locked",
    "The native helper checks lock state on every platform. Vixi blocks desktop work if the session is locked or its state cannot be read.",
  ],
  [
    "A window holds instructions for the model",
    "Text from the screen is quoted and marked as untrusted. The agent has a short list of steps to choose from, and none of them runs a program or a script.",
  ],
  [
    "The agent goes where you do not want it",
    "Terminals, System Settings, mail, banking apps and the clipboard ask you every time. Stop and Take over are on the window itself, and lift the pen in the middle of a line.",
  ],
  [
    "A password or a token is on the screen",
    "Private keys, tokens and secret links are masked in text. Pictures are not masked: what is visible in a window is visible in its screenshot.",
  ],
] as const;

const proofs = [
  "Typing in a window behind yours leaves yours in front.",
  "Two windows of one app are typed in by turns, and each gets its own text.",
  "An app that puts itself in front goes back.",
  "After a step in the app you are in yourself, your window has the keyboard again.",
  "Nothing reaches a password field: not by a click, a Tab or a paste.",
  "A curve arrives as one press, many moves and one release, even if the app is slow to paint.",
  "An app that replaces itself while it starts can still be read.",
];

const others = [
  {
    name: "cua-driver",
    use: "is what Vixi stands on. By itself it runs on Windows and Linux too, attaches to browsers, records what it does and takes scripts.",
  },
  {
    name: "Peekaboo",
    use: "is also a command-line tool with an agent of its own, and reaches the Dock, the menu bar and Spaces.",
  },
  {
    name: "Vixi Computer Use",
    use: "lets agents work in desktop apps on macOS, Windows and Linux while you keep using your computer.",
  },
];

function Live() {
  return (
    <Part
      id="live"
      title="Watch it live, in the chat"
      lead="In T3 Code and Vixi, the chat shows the window your agent is in. Several windows make a stack. There is nothing to turn on."
    >
      <div className="mt-12">
        <Films folder="vixi-computer" films={live} />
      </div>
      <ul className="mt-14 grid gap-4 sm:gap-5 lg:grid-cols-3">
        {liveRules.map(([title, body], i) => (
          <li key={title}>
            <InfoCard title={title} body={body} index={i} />
          </li>
        ))}
      </ul>
      <p className="feature-note vc-note">
        On macOS and Windows, with Codex and with Claude Code 2.1.301 or later. The floating window
        stays away while you share or record the screen, as far as Vixi can tell.{" "}
        <a href={source("docs/ARCHITECTURE.md#9-live-preview")}>How it works</a> and{" "}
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
      title="The same four tasks, three tools"
      lead="A spreadsheet, a PDF and a photo, menus and dialogs, a brush on a canvas. All three tools finish them, and all three may take the front window. The difference is what it costs, and whether you can go on working meanwhile."
    >
      <SummaryTable names={systems.map(short)} rows={summary} />
      <details className="vc-details mt-8">
        <summary>Every task, and cua-driver with its full tool list</summary>
        <div className="vc-panel vc-scroll mt-5" tabIndex={0} role="region" aria-label="Every task">
          <table className="vc-table vc-tasks">
            <thead>
              <tr>
                <td />
                {everySystem.map((s) => (
                  <th key={s} scope="colgroup" colSpan={3}>
                    {names[s]}
                  </th>
                ))}
              </tr>
              <tr>
                <th scope="col">Task</th>
                {everySystem.map((s) => (
                  <Fragment key={s}>
                    <th scope="col">Done</th>
                    <th scope="col">Calls</th>
                    <th scope="col">Seconds</th>
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {bench.tasks.map(({ title, apps, results }) => {
                const facts = results as Record<System, Facts>;
                const best = (what: "calls" | "seconds") =>
                  Math.min(...everySystem.map((s) => facts[s][what]));
                const most = Math.max(...everySystem.map((s) => facts[s].passed));
                return (
                  <tr key={title}>
                    <th scope="row">
                      {title} ({apps})
                    </th>
                    {everySystem.map((s) => (
                      <Fragment key={s}>
                        <td data-best={facts[s].passed === most || undefined}>
                          {facts[s].passed}/{facts[s].trials}
                        </td>
                        <td data-best={facts[s].calls === best("calls") || undefined}>
                          {facts[s].calls}
                        </td>
                        <td data-best={facts[s].seconds === best("seconds") || undefined}>
                          {Math.round(facts[s].seconds)}
                        </td>
                      </Fragment>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
      <p className="feature-note vc-note">
        Medians of 12 tasks done by Gemini Helium on a MacBook Pro, each in a fresh copy of macOS,
        at the list prices of December 22, 2026. cua-driver is shown with its default tools. With
        its full list it was slower and dearer, but only 21% of the typing got lost. When somebody
        types without ever pausing, Vixi waits instead of taking the keyboard, so it did not finish
        those three tasks. See{" "}
        <a href={source("bench/tasks.mjs")}>the tasks and how they are graded</a> and{" "}
        <a href={source("docs/COMPARISON.md")}>the method and its limits</a>.
      </p>
    </Part>
  );
}

function Demos() {
  return (
    <Part
      id="demos"
      title="Agents at work"
      lead="Three recordings of agents working on their own, while somebody types in TextEdit. Each one names the model that did it. They run at their original speed, so the time the model thinks is in them. To skip through it, use the speed button."
    >
      <div className="mt-12">
        <Films folder="vixi-computer" films={demos} />
      </div>
    </Part>
  );
}

function Architecture() {
  return (
    <Part
      id="architecture"
      tone="mist"
      title="How the desktop tools fit together"
      lead="A call goes down through them and its answer comes back up. What may touch your apps draws nothing, and what draws may touch nothing."
    >
      <Layers layers={layers} why="Why it is separate." />
      <Text className="mt-10">
        <p>
          On macOS, Windows and Linux, the optional Krita and LibreOffice Calc bridges let agents
          paint and edit spreadsheets in the background without moving your mouse or taking focus.
          Windows and Linux keep foreground input disabled by default.
        </p>
      </Text>
      <p className="feature-note vc-note">
        There are no npm dependencies at run time. Follow one call through the source in{" "}
        <a href={source("docs/ARCHITECTURE.md")}>the architecture guide</a>.
      </p>
    </Part>
  );
}

function Tokens() {
  return (
    <Part id="tokens" title="Why it takes few tokens">
      <Text className="mt-8">
        <p>
          A model remembers nothing between requests. Its client sends the whole conversation again
          each time: the list of tools, every call and every result. So a window read early in a
          task is read again with every request after it. Caching makes the repeats cheaper, but
          they still fill the context window.
        </p>
        <pre className="vc-formula" tabIndex={0}>
          <code>
            tokens read = tool list × (calls + 1) + Σ size of result i × requests after it
          </code>
        </pre>
        <p>
          Two things make that number small: small results, and few requests. This is one
          spreadsheet, as each tool hands it to the model in text:
        </p>
      </Text>
      <Outlines
        outlines={systems.map((s) => ({
          name: short(s),
          tokens: read.tokens[s],
          text: outline(s),
        }))}
      />
      <Text>
        <p>
          Vixi puts a row of the table on one line. It leaves out empty cells, positions and
          identifiers, because an agent acts on a control by its handle. cua-driver writes a line
          for every cell, the empty ones too, and Peekaboo adds the place and the size of everything
          it lists. The rest is done in the same spirit:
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
    <Part id="time" tone="mist" title="Why it takes little time">
      <Text className="mt-8">
        <p>
          A click takes milliseconds. The model needs seconds to decide on the next one. So the time
          a task takes is mostly the number of times the model has to be asked. This is the
          spreadsheet task: add a column of formulas, sort the table by it, save the file.
        </p>
      </Text>
      <Lanes lanes={lanes} />
      <Text>
        <p>
          With one call an agent fills in a table, picks a menu item, answers the dialog that opens
          and saves the file. Between those steps Vixi waits only for what it needs:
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
    </Part>
  );
}

function Strokes() {
  return (
    <div className="vc-circles">
      {strokes.map(({ label, path }, i) => (
        <figure key={label} data-ours={i === 1 || undefined}>
          <svg viewBox="0 0 200 200" role="img" aria-label={label}>
            <path d={path} />
            {points.map(([x, y]) => (
              <circle key={x} className="dot" cx={x} cy={y} r="3" />
            ))}
          </svg>
          <figcaption>{label}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function HardParts() {
  return (
    <Part id="hard" title="How macOS handles background input">
      <HardPart
        title="The app that steps in front of you"
        href={source("native/app/FrontGuard.swift")}
        link="FrontGuard.swift"
        visual={
          <Code>
            <Dim>an agent opens LibreOffice in the background</Dim>
            {`

you type        Thursday is better for us, bec
`}
            <em>{`LibreOffice     is ready, and puts itself in front`}</em>
            {`
macOS           tells Vixi
Vixi            was that you? No click, no
                Command key, no Spotlight
Vixi            gives your window the front back
you type        ause of the market stall`}
          </Code>
        }
      >
        <p>
          Some apps put themselves in front whenever they open a window, however politely they were
          started. That can be ten seconds after the click that caused it. By then you are in the
          middle of a sentence, and the rest of it goes into the agent's spreadsheet. It ruined two
          of our own recordings.
        </p>
        <p>
          So for as long as an agent works in an app, Vixi watches for that app to come to the
          front, and gives the front back within a blink. Unless you asked for the app yourself. A
          click, the app switcher, another Space and Spotlight all count as you.
        </p>
      </HardPart>

      <HardPart
        title="One keyboard per app"
        href={source("native/app/KeyWindow.swift")}
        link="KeyWindow.swift"
        visual={
          <Code>
            <Dim>{`// An app that is active already does not change its key
// window, and one that is busy sees only the last of the two.`}</Dim>
            {`
func activate(_ window: CGWindowID) {
  SkyLight.activate(window: window, false)
  wait { !isActive }
  SkyLight.activate(window: window, true)
  SkyLight.makeKey(window: window)
  wait { isActive && focused == window }
}`}
          </Code>
        }
      >
        <p>
          On a Mac a click belongs to a window, but text belongs to an app. It goes to whichever of
          the app's windows had the keyboard last. An agent that fills in two spreadsheets by turns
          would write into the wrong one, without any error.
        </p>
        <p>
          Before it types, Vixi moves the app's keyboard to the right window, far behind yours. The
          app is told that it is no longer active, and then that it is, with the other window. The
          two messages must not overtake each other: when the app was busy, one key in ten still
          went astray. So Vixi waits until the app itself says that it has let go.
        </p>
      </HardPart>

      <HardPart
        title="A cursor that does not lie"
        href={source("src/pointer.ts")}
        link="pointer.ts"
        visual={
          <Code>
            {`daemon   → overlay   go to "Save", say "Clicking Save"
overlay  → daemon    { ms: 312, visible: true }
`}
            <Dim>{`                     … 312 ms …`}</Dim>
            {`
daemon   → app       click

`}
            <Dim>the window is covered</Dim>
            {`
overlay  → daemon    { ms: 0, visible: false }
daemon   → app       click, at once`}
          </Code>
        }
      >
        <p>
          The cursor on the agent's window is drawn, because the real one is yours. In our first
          version it was only a decoration, and the clicks happened before it got there. You saw
          results and never the reason for them.
        </p>
        <p>
          Now the program that draws the cursor decides how long it takes to its target, and says
          so. The click is sent as it arrives. If nobody can see the window, there is nothing to
          wait for, and the steps follow each other at once.
        </p>
      </HardPart>

      <HardPart
        title="A curve made of straight lines"
        href={source("native/app/Pen.swift")}
        link="Pen.swift"
        visual={<Strokes />}
      >
        <p>
          A tool that drags from one point to the next draws a curve as many short lines. Each of
          them is a stroke of its own to a painting app, with its own start and end, and every one
          goes into the undo list. So Vixi has a pen. It presses once, follows a smooth line through
          all the points, and lets go once.
        </p>
        <p>
          Our circles still came out with corners. While a painting app is busy with one move of the
          mouse, macOS merges the ones behind it into a single jump. Now the pen puts something
          between any two moves that no app reacts to, a scroll by nothing in no window, and every
          point arrives. It also waits for the app after each one, so the cursor stays with the
          paint.
        </p>
      </HardPart>

      <HardPart
        title="Apps that say nothing"
        href={source("native/app/Click.swift")}
        link="Click.swift and Keys.swift"
        visual={
          <Code>
            <Dim>what a double click has to look like</Dim>
            {`
move   412, 268
move   412, 268
press  412, 268    click 1
release
`}
            <em>{`move   412, 268`}</em>
            <Dim>{`    without it, Blender
                   ignores the second one`}</Dim>
            {`
press  412, 268    click 2
release`}
          </Code>
        }
      >
        <p>
          Most apps tell macOS what is in their windows, so that a screen reader can read them out.
          Blender and most games draw everything themselves and tell it nothing. There is no button
          to ask for, only a picture.
        </p>
        <p>
          There the agent works from the picture, and Vixi sends each click and key the way a real
          mouse and keyboard would. Small things decide whether it works. Blender counts Shift only
          if the Shift key itself goes down, and takes the second click of a double click only if
          the mouse has moved in between.
        </p>
      </HardPart>
    </Part>
  );
}

function Security() {
  return (
    <Part id="security" tone="ink" title="Built for a computer that holds your life">
      <div className="mt-12">
        <Threats threats={threats} />
      </div>
      <Text className="mt-10">
        <p>
          <strong>What it cannot do</strong> is make a model immune to being misled. The agent acts
          as you in the apps you allow. Use a client that asks before risky actions, and press Stop
          whenever you want. Programs that run as you are inside the fence: they can use Vixi's
          permissions, as they could those of any automation tool. The{" "}
          <a href={source("SECURITY.md")}>security page</a> lists every protection and its limits.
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
          More than 500 unit tests cover the logic. 12 end-to-end tests run the built server on a
          Mac, in a small app that writes down everything it receives. They check what only a real
          Mac can show:
        </p>
      </Text>
      <Reveal className="mt-10">
        <Checks items={proofs} className="grid gap-x-16 gap-y-4 !space-y-0 md:grid-cols-2" />
      </Reveal>
      <Text className="mt-10">
        <p>
          The demos are tests as well. In every one of them somebody types notes the whole time.
          When a letter of those notes turned up in the agent's window, we threw the recording away
          and fixed the cause.
        </p>
      </Text>
    </Part>
  );
}

function Install() {
  return (
    <Part
      id="install"
      title="Install it"
      lead="Use Node.js 22 or newer on macOS 14+, Windows 10/11 or Linux. On Wayland, cua-driver controls windows through XWayland."
    >
      <div className="mt-12 max-w-[860px]">
        <InstallSteps
          steps={[
            {
              id: "build",
              text: "Get the code and build it. You need Apple command line tools on macOS, Rust with Cargo on Windows, or system Python 3 with GTK3/Cairo and AT-SPI bindings on Linux.",
              code: `git clone ${repo}.git\ncd vixi-computer\nnpm ci\nnpm run build:all`,
            },
            {
              id: "setup",
              text: "Download the pinned driver. On macOS, grant Accessibility and Screen Recording when prompted.",
              code: "node dist/cli.mjs setup",
            },
            {
              id: "server",
              text: "Print the MCP configuration and commands with the paths for your computer.",
              code: "node dist/cli.mjs install",
            },
            {
              id: "try",
              text: "Ask your agent to “open Calculator in the background and work out 128 × 64”.",
            },
          ]}
        />
        <p className="feature-note vc-note">
          Setup for Codex, Gemini CLI and other clients is in the{" "}
          <a href={`${repo}#quick-start`}>README</a>. Vixi Computer Use is free under the MIT
          license.
        </p>
      </div>
    </Part>
  );
}

function ComputerPageBody() {
  return (
    <>
      <FeatureHero
        title="Desktop control built for language models"
        lead="Vixi Computer Use lets coding agents work in desktop apps on macOS, Windows and Linux while you keep typing in your own window. It is an open-source MCP server, so it works with Claude Code, Codex, Gemini CLI, Cursor and any other MCP client."
        pose="idea"
        repo={repo}
        repoLabel="Read the code"
        docsHref="/docs/vixi-computer"
        installHref="#install"
      >
        An agent that uses your computer can cost you two things: tokens for everything it reads,
        and your own mouse, keyboard and screen while it works. This page shows how Vixi keeps the
        first low and leaves you the second, what we measured, and the parts that were hard to get
        right.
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
      <FeatureEnd current="computer" />
    </>
  );
}

export const ComputerPage = withPageI18n(ComputerPageBody);
