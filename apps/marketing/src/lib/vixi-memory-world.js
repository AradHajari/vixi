/* oxlint-disable */
// Made by scripts/sync-vixi-memory.mjs from web/mock in Vixi Memory (MIT). Change it there.
const ahead = 0;
const now = () => Date.now() + ahead;
const UNSORTED$1 = "Unsorted";
/** The sections that are known from the start, in their order. */
const KNOWN = {
  Me: {
    light: "#8e650a",
    dark: "#eec300",
  },
  "How I work": {
    light: "#005726",
    dark: "#6bec97",
  },
  Taste: {
    light: "#940470",
    dark: "#df65a7",
  },
  People: {
    light: "#7a5bc0",
    dark: "#b8a8fd",
  },
  Work: {
    light: "#971a12",
    dark: "#e86c45",
  },
  Projects: {
    light: "#0046b8",
    dark: "#3f9cff",
  },
  "Devices & tools": {
    light: "#017a87",
    dark: "#26cbc7",
  },
};
const SECTIONS = Object.keys(KNOWN);
const GREY = {
  light: "#61667c",
  dark: "#8d91a6",
};
const lower = (name) => name.trim().toLowerCase();
new Map(Object.entries(KNOWN).map(([name, colour]) => [lower(name), colour])).set(
  lower(UNSORTED$1),
  GREY,
);
/** Where chats outside of any project took place. */
const NO_PROJECT = "no project";
/** Short names for projects: the last part of the whole name, and the owner too where two would look the same. */
function titles(projects) {
  const last = (name) => (name === "no project" ? "Other chats" : name.split("/").at(-1));
  const seen = /* @__PURE__ */ new Map();
  for (const { name } of projects) seen.set(last(name), (seen.get(last(name)) ?? 0) + 1);
  return (name) =>
    (seen.get(last(name)) ?? 0) > 1 ? name.split("/").slice(-2).join("/") : last(name);
}
/** The first words of a sentence, cut between words. */
function short(text, max = 30) {
  if (text.length <= max) return text.replace(/\.$/, "");
  const cut = text.slice(0, max + 1);
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > max / 2 ? end : max).replace(/[,;:.]$/, "")}…`;
}
const hex = () =>
  Math.floor(Math.random() * 2 ** 32)
    .toString(16)
    .padStart(8, "0");
const randomBytes = (length) => ({
  toString: () => (hex() + hex() + hex() + hex()).slice(0, 2 * length),
  readUInt16BE: () => Math.floor(Math.random() * 2 ** 16),
});
const createHash = () => {
  let text = "";
  const hash = {
    update: (more) => ((text += more), hash),
    digest: () =>
      [1, 2, 3, 4]
        .map((seed) => {
          let state = 0x811c9dc5 ^ seed;
          for (let i = 0; i < text.length; i++)
            state = Math.imul(state ^ text.charCodeAt(i), 16777619);
          return (state >>> 0).toString(16).padStart(8, "0");
        })
        .join(""),
  };
  return hash;
};
/** Waits for a yes, or disagrees with another. */
function needsYou(note) {
  return !(note.confirmed || note.accepted) || note.conflictsWith.length > 0;
}
const LETTER = /[\p{L}\p{N}\p{M}]/u;
const WORDS$1 = /[\p{L}\p{N}\p{M}]+/gu;
/** Written without spaces between words, so a word can begin anywhere. */
const NO_SPACES =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** What people leave out when they type: accents, Hebrew and Arabic vowel signs, and the line that makes a word longer. */
const SIGNS = /[\u0300-\u036f\u0591-\u05c7\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/g;
/** Lower case, without accents and vowel signs. */
function plain$1(text) {
  if (/^[\0-\x7f]*$/.test(text))
    return {
      letters: text.toLowerCase(),
      places: null,
    };
  let letters = "";
  const places = [];
  let at = 0;
  for (const letter of text) {
    const base = letter.normalize("NFD").replace(SIGNS, "").toLowerCase();
    for (let i = 0; i < base.length; i++) places.push(at);
    letters += base;
    at += letter.length;
  }
  places.push(at);
  return {
    letters,
    places,
  };
}
function wordsOf(query) {
  return [...new Set(plain$1(query).letters.match(WORDS$1) ?? [])];
}
/** Where the letters from `start` to `end` stand in the real text. */
function inText({ places }, start, end) {
  if (!places) return [start, end];
  let after = end;
  while (after < places.length - 1 && places[after] === places[end - 1]) after++;
  return [places[start], places[after]];
}
function find(text, words) {
  const { letters } = text;
  if (!words.length || !words.every((word) => letters.includes(word))) return null;
  const marks = [];
  let whole = 0;
  for (const word of words) {
    const isAnywhere = NO_SPACES.test(word);
    let isThere = false;
    let isWhole = false;
    for (let at = letters.indexOf(word); at >= 0; at = letters.indexOf(word, at + word.length)) {
      const before = letters[at - 1] ?? " ";
      if (!isAnywhere && LETTER.test(before) && !NO_SPACES.test(before)) continue;
      const end = at + word.length;
      isThere = true;
      isWhole ||= !LETTER.test(letters[end] ?? " ");
      marks.push(inText(text, at, end));
    }
    if (!isThere) return null;
    whole += Number(isWhole);
  }
  return {
    marks: joined(marks),
    whole,
  };
}
/** In order, and as one where they touch. */
function joined(marks) {
  const out = [];
  for (const [from, to] of marks.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
/** Where words of the text begin with a word of the query, or null when one of them is nowhere. */
const matchWords = (text, words) => find(plain$1(text), words)?.marks ?? null;
const PROJECTS = [
  [
    "tidemark",
    142,
    [
      "the tide curve",
      "the harbour search",
      "offline charts",
      "the wind overlay",
      "the tide table export",
      "station names",
      "the forecast cache",
      "the moon phase widget",
      "the depth contours",
      "the login screen",
      "the unit switch",
      "sunrise times",
      "the anchor alarm",
      "map gestures",
    ],
  ],
  [
    "fernleaf-shop",
    88,
    [
      "the checkout",
      "plant care emails",
      "the stock count",
      "the gift card flow",
      "product photos",
      "the shipping rates",
      "the returns page",
      "the wishlist",
      "the search filters",
      "order receipts",
    ],
  ],
  [
    "kettle",
    61,
    [
      "the timer queue",
      "the config file",
      "shell completions",
      "the progress bar",
      "error messages",
      "the release script",
      "task dependencies",
      "the watch mode",
      "the man page",
    ],
  ],
  [
    "inkwell-press",
    47,
    [
      "the footnotes",
      "the RSS feed",
      "image captions",
      "the print stylesheet",
      "the draft preview",
      "the archive page",
      "syntax colours",
      "the reading time",
    ],
  ],
  [
    "greenhouse-sensors",
    39,
    [
      "the soil probe",
      "the sleep cycle",
      "the radio packets",
      "the battery estimate",
      "the humidity curve",
      "firmware updates",
      "the calibration page",
    ],
  ],
  [
    "loopstation",
    34,
    [
      "the metronome",
      "the overdub button",
      "input latency",
      "the waveform view",
      "track fades",
      "the MIDI mapping",
    ],
  ],
  [
    "dotfiles",
    26,
    [
      "the zsh prompt",
      "the tmux keys",
      "the git aliases",
      "the new laptop setup",
      "the editor theme",
    ],
  ],
  [
    "contour",
    22,
    [
      "the hill shading",
      "tile loading",
      "the label placement",
      "the slope colours",
      "the GPX import",
    ],
  ],
  [
    "recipe-box",
    16,
    ["the shopping list", "ingredient parsing", "the unit conversion", "the photo import"],
  ],
  ["tidemark-watch", 12, ["the watch face", "the complication", "background refresh"]],
  ["thesis-figures", 8, ["the scatter plots", "the colour scale", "the export to PDF"]],
  ["scratch", 5, ["a date parser", "a tiny router", "an SVG clock"]],
];
const NOTES = [
  {
    project: null,
    text: "Uses pnpm in every project.",
    title: "Uses pnpm in every project",
    place: ["How I work", "Tools"],
    about: ["pnpm", "packages"],
    used: 19,
    days: 46,
    agent: "claude",
    said: "Why is there a package-lock.json again? [I moved everything to pnpm], please remove it and use the workspace file.",
    answer:
      "Removed `package-lock.json` and installed with pnpm. The workspace file already lists both packages.",
    before: [
      {
        text: "Uses npm, with one lock file per project.",
        days: 298,
      },
      {
        text: "Uses yarn for anything with more than one package.",
        days: 402,
      },
    ],
  },
  {
    project: null,
    text: "Commit messages are one plain sentence, without prefixes like feat or fix.",
    title: "Commit messages are one plain sentence",
    place: ["How I work", "Git"],
    about: ["git", "commits"],
    days: 121,
    agent: "claude",
    said: "Can you redo that commit message? [One plain sentence, no feat: or fix: in front]. The diff says the rest.",
    answer: "Done. It now reads: Show the next low tide on the start page.",
  },
  {
    project: null,
    text: "Prefers small pull requests: one change, under 300 lines.",
    title: "Small pull requests, one change each",
    place: ["How I work", "Git"],
    about: ["git", "review"],
    days: 210,
    agent: null,
  },
  {
    project: null,
    text: "Wants to see a failing test before a bug fix.",
    title: "A failing test before the fix",
    place: ["How I work", "Testing"],
    about: ["tests"],
    days: 164,
    agent: "claude",
    said: "Hold on. [Show me a test that fails first], then fix it. Otherwise I can't tell whether it was that.",
    answer:
      "The test fails with `expected 04:12, got 05:12`. That is the missing daylight saving hour. Fixing it now.",
  },
  {
    project: null,
    text: "Writes interface text in British English and avoids exclamation marks.",
    title: "British English, no exclamation marks",
    place: ["How I work", "Writing"],
    about: ["writing"],
    days: 188,
    agent: "claude",
    said: "[British spelling please, and no exclamation marks anywhere]. We are not that excited about tides.",
    answer:
      "Changed `color` to `colour` in the settings text and took out the three exclamation marks.",
  },
  {
    project: null,
    text: "Works from Gothenburg, so times in logs and tests are Europe/Stockholm.",
    title: "Works from Gothenburg, on Stockholm time",
    place: ["Me", "Home"],
    about: ["time"],
    days: 232,
    agent: "codex",
    said: "The timestamps look wrong to you because [I'm in Gothenburg, everything here is Stockholm time].",
    answer:
      "That explains the two hours. I set the time zone in the test setup instead of relying on the machine.",
  },
  {
    project: null,
    text: "Do not add a dependency without asking. Mara would rather read 50 lines than install a package.",
    title: "Ask before adding a package",
    place: ["How I work", "Tools"],
    about: ["packages"],
    days: 95,
    agent: "claude",
    said: "Please [ask before you add a package]. I would rather read fifty lines of our own code.",
    answer: "Understood. I removed `lodash.debounce` and wrote the eight lines it takes.",
  },
  {
    project: null,
    text: "Fridays are for reading and tidying up, not for releases.",
    title: "No releases on Fridays",
    place: ["How I work", "Git"],
    about: ["releases"],
    days: 74,
    agent: "claude",
    said: "Let's leave that for Monday. [I don't release on Fridays] any more.",
    answer: "I left the version as it is and put the release notes in a draft.",
  },
  {
    project: null,
    text: "Uses the MacBook Pro for work and the Air on the boat, often without a connection.",
    title: "MacBook Pro for work, Air on the boat",
    place: ["Devices & tools"],
    about: ["computers"],
    days: 60,
    agent: null,
  },
  {
    project: null,
    text: "Reads diffs on a phone in the evening, so summaries should come before code.",
    title: "Summaries before code",
    place: ["How I work", "Reviews"],
    about: ["review"],
    days: 2,
    agent: "codex",
    said: "Can you start with what changed in two sentences? [I read these on my phone at night].",
    answer: "Of course. In short: the export now streams, and memory stays under 40 MB.",
  },
  {
    project: null,
    text: "Mara has a cat called Pixel, who walks over the keyboard.",
    title: "A cat called Pixel",
    place: ["Me", "Home"],
    about: [],
    days: 109,
    agent: "claude",
    confirmed: false,
    used: 1,
    said: "Ignore the row of j's, [that was Pixel, my cat, on the keyboard again].",
    answer: "Ignored. Say hello to Pixel.",
  },
  {
    project: "tidemark",
    text: "Tide times come from the Swedish weather service, and are cached for six hours.",
    title: "Tide times are cached for six hours",
    place: ["Projects", "Tidemark", "Tide data"],
    about: ["tides", "cache"],
    days: 260,
    agent: "claude",
    said: "[Six hours is plenty for the cache], the stations only publish four times a day.",
    answer:
      "Set to six hours. The next request after that refreshes in the background, so nobody waits for it.",
    before: [
      {
        text: "Tide times are cached for one hour.",
        days: 301,
      },
    ],
  },
  {
    project: "tidemark",
    text: "Heights are stored in centimetres and only turned into feet on screen.",
    title: "Heights are stored in centimetres",
    place: ["Projects", "Tidemark"],
    about: ["units"],
    days: 244,
    agent: "claude",
    said: "Rule for the whole app: [centimetres everywhere, feet only when we draw it].",
    answer:
      "I moved the conversion into `formatHeight` and removed it from the three places that stored feet.",
  },
  {
    project: "tidemark",
    text: "The anchor alarm must work without a connection.",
    title: "Works with no signal at all",
    place: ["Projects", "Tidemark", "Anchor alarm"],
    about: ["anchor alarm", "offline"],
    days: 131,
    agent: "claude",
    said: "This is the one thing that can't fail: [the anchor alarm has to work with no signal at all].",
    answer:
      "It now only uses the position from the phone. I added a test that runs with the network switched off.",
  },
  {
    project: "tidemark",
    text: "Beta testers are Jonas and the sailing club in Marstrand. They get builds on Tuesdays.",
    title: "Beta builds go out on Tuesdays",
    place: ["Projects", "Tidemark", "Releases"],
    about: ["testers", "releases"],
    days: 88,
    agent: "claude",
    said: "[Send builds on Tuesdays, to Jonas and the Marstrand club]. They sail on Wednesdays.",
    answer: "The release job now runs on Tuesday at 09:00.",
  },
  {
    project: "tidemark",
    text: "Charts are drawn with WebGL. The canvas version was too slow on the old iPad.",
    title: "Charts are drawn with WebGL",
    place: ["Projects", "Tidemark", "Charts"],
    about: ["charts"],
    days: 203,
    agent: "codex",
    said: "I tried it on the old iPad. [Canvas is too slow there, let's go with WebGL].",
    answer: "Switched the chart layer. The iPad now holds 60 frames a second while panning.",
  },
  {
    project: "tidemark",
    text: "Station names keep their Swedish letters in search, but å also matches a.",
    title: "Search ignores accents",
    place: ["Projects", "Tidemark"],
    about: ["search", "stations"],
    days: 57,
    agent: "claude",
    said: "Searching for Marstrand works, but [people type Hallo when they mean Hållö]. Both should find it.",
    answer: "Search now compares without accents and still shows the real name.",
  },
  {
    project: "tidemark",
    text: "The app opens on the last harbour, not on a map of Sweden.",
    title: "Opens on the last harbour",
    place: ["Projects", "Tidemark"],
    about: ["start page"],
    days: 34,
    agent: "claude",
    said: "Nobody wants to see the whole country first. [Open on the harbour I looked at last].",
    answer:
      "It remembers the last harbour and opens there. The first start still asks for a place.",
    confirmed: false,
    accepted: true,
  },
  {
    project: "tidemark",
    text: "Low tide is shown in amber, never in red, because red means danger at sea.",
    title: "Low tide is amber, never red",
    place: ["Projects", "Tidemark"],
    about: ["colours"],
    days: 21,
    agent: "claude",
    said: "Can we not use red? [Red means danger on a chart]. Amber is fine for low water.",
    answer: "Low water is amber now. Red is only left in the anchor alarm.",
  },
  {
    project: "tidemark",
    text: "Forecasts older than a day are shown grey with their age.",
    title: "Old forecasts are grey, with their age",
    place: ["Projects", "Tidemark", "Tide data"],
    about: ["forecast", "offline"],
    days: 12,
    agent: "claude",
    said: "If it's old, say so. [Grey it out after a day and show how old it is].",
    answer: "Old forecasts are grey and say, for example, “from yesterday, 18:00”.",
  },
  {
    project: "tidemark",
    text: "The wind overlay uses metres per second. Knots are a setting.",
    title: "Wind in metres per second",
    place: ["Projects", "Tidemark"],
    about: ["units", "wind"],
    days: 9,
    agent: "codex",
    said: "[Metres per second by default, knots in the settings]. Jonas will complain otherwise.",
    answer: "Added the setting. The default follows the region of the phone.",
  },
  {
    project: "tidemark",
    text: "Map tiles come from a server Mara runs herself, at most 40 requests a second.",
    title: "At most 40 tiles a second",
    place: ["Projects", "Tidemark", "Charts"],
    about: ["charts", "tiles"],
    days: 1,
    agent: "claude",
    confirmed: false,
    said: "Careful with the tile loading, [the little server can take about 40 requests a second].",
    answer: "I limited it to 32 at a time and tiles outside the screen are dropped from the queue.",
  },
  {
    project: "tidemark",
    text: "Version 3 ships before the season starts on 1 May.",
    title: "Version 3 ships before 1 May",
    place: ["Projects", "Tidemark", "Releases"],
    about: ["releases"],
    days: 4,
    agent: "claude",
    confirmed: false,
    said: "We have some room. [Version 3 has to be out before the first of May], that's when the season starts.",
    answer: "Then the offline charts can move to April. I updated the plan.",
  },
  {
    project: "fernleaf-shop",
    text: "Prices are stored without VAT. The shop adds 25 percent when it shows them.",
    title: "Prices are stored without VAT",
    place: ["Projects", "Fernleaf shop"],
    about: ["prices"],
    days: 280,
    agent: "claude",
    said: "[Prices in the database are without VAT], the 25 percent is added when we show them.",
    answer: "I renamed the column to `price_before_tax` so nobody mixes them up.",
  },
  {
    project: "fernleaf-shop",
    text: "Orders placed before two leave the same day.",
    title: "Orders before two leave the same day",
    place: ["Projects", "Fernleaf shop", "Shipping"],
    about: ["shipping"],
    days: 143,
    agent: "claude",
    said: "The rule is simple: [before two o'clock it goes out the same day].",
    answer: "The product page now counts down to 14:00 and then says tomorrow.",
    before: [
      {
        text: "Orders placed before noon leave the same day.",
        days: 215,
      },
    ],
  },
  {
    project: "fernleaf-shop",
    text: "Large plants are never sent by post. They are picked up or delivered in Gothenburg.",
    title: "Large plants are never posted",
    place: ["Projects", "Fernleaf shop", "Shipping"],
    about: ["shipping"],
    days: 139,
    agent: "claude",
    said: "Please block that. [Anything over 80 cm can't go by post], we lost two monsteras that way.",
    answer: "Plants over 80 cm now only offer pick-up and local delivery.",
  },
  {
    project: "fernleaf-shop",
    text: "Care emails go out three days after delivery, once per plant.",
    title: "Care emails after three days",
    place: ["Projects", "Fernleaf shop"],
    about: ["emails"],
    days: 66,
    agent: "claude",
    said: "[Three days after it arrives, one email per plant], and never two on the same day.",
    answer: "Done, with a queue that keeps a day between emails to the same person.",
  },
  {
    project: "fernleaf-shop",
    text: "Elin packs the orders and only has a phone, so the stock page must work with one thumb.",
    title: "Stock page works with one thumb",
    place: ["Projects", "Fernleaf shop"],
    about: ["stock"],
    days: 41,
    agent: "claude",
    said: "Remember that [Elin does the stock count on her phone, with one hand].",
    answer: "The buttons moved to the bottom and are large enough for a thumb.",
  },
  {
    project: "fernleaf-shop",
    text: "Payments go through Klarna and cards. Swish is planned for spring.",
    title: "Klarna and cards, Swish in spring",
    place: ["Projects", "Fernleaf shop"],
    about: ["payments"],
    days: 29,
    agent: "codex",
    said: "[Klarna and cards for now, Swish in spring].",
    answer: "I left a place for Swish in the list of methods, switched off.",
  },
  {
    project: "fernleaf-shop",
    text: "Product photos are square, on a pale grey background, at least 1,600 pixels.",
    title: "Product photos are square, on pale grey",
    place: ["Projects", "Fernleaf shop"],
    about: ["photos"],
    days: 3,
    agent: "opencode",
    confirmed: false,
    said: "Can you check the uploads? [Square, light grey background, 1600 pixels or more].",
    answer: "Uploads that are smaller or not square are now refused with a sentence that says why.",
  },
  {
    project: "kettle",
    text: "Kettle has no network code at all, on purpose.",
    title: "No network code at all",
    place: ["Projects", "Kettle"],
    about: ["scope"],
    days: 251,
    agent: "claude",
    said: "No update check. [Kettle never touches the network], that's a promise in the readme.",
    answer: "Removed the update check and the crate it needed.",
  },
  {
    project: "kettle",
    text: "Error messages say what to type next.",
    title: "Errors say what to type next",
    place: ["Projects", "Kettle"],
    about: ["errors"],
    days: 177,
    agent: "claude",
    said: "An error that only says no is useless. [Tell people what to type next].",
    answer: "Unknown tasks now suggest the closest name: `Did you mean: kettle brew`.",
  },
  {
    project: "kettle",
    text: "Supports the last two stable versions of Rust.",
    title: "The last two versions of Rust",
    place: ["Projects", "Kettle"],
    about: ["rust"],
    days: 109,
    agent: "codex",
    said: "[Last two stable versions is enough], nobody has asked for more.",
    answer: "The checks now run on those two.",
    before: [
      {
        text: "Supports Rust 1.70 and newer.",
        days: 320,
      },
    ],
  },
  {
    project: "kettle",
    text: "Tasks run in the order they are written unless one says it needs another.",
    title: "Tasks run in the order they are written",
    place: ["Projects", "Kettle"],
    about: ["tasks"],
    days: 52,
    agent: "claude",
    said: "Keep it boring: [top to bottom, unless a task says it needs another one].",
    answer: "That is how it works now, and a circle between tasks is an error that names both.",
  },
  {
    project: "kettle",
    text: "Releases are cut with one script, `just release`, from the main branch.",
    title: "Releases with one script",
    place: ["Projects", "Kettle"],
    about: ["releases"],
    days: 26,
    agent: "claude",
    said: "Please don't tag by hand. [Everything goes through just release].",
    answer: "I used `just release` and it published 0.9.2.",
  },
  {
    project: "inkwell-press",
    text: "The blog must be readable without JavaScript.",
    title: "Readable without JavaScript",
    place: ["Projects", "Inkwell press"],
    about: ["scope"],
    days: 236,
    agent: "claude",
    said: "[It has to read well without JavaScript]. Everything else is decoration.",
    answer: "Footnotes are plain links again. The preview on hover is added on top.",
  },
  {
    project: "inkwell-press",
    text: "Drafts live in the drafts folder and never appear in the feed.",
    title: "Drafts never reach the feed",
    place: ["Projects", "Inkwell press"],
    about: ["feed"],
    days: 152,
    agent: "claude",
    said: "A draft went out in the feed yesterday. [Nothing from drafts may ever be in the feed].",
    answer: "Fixed, with a test that builds a site with one draft and reads the feed.",
  },
  {
    project: "inkwell-press",
    text: "Body text is set at 19 pixels with lines of about 65 letters.",
    title: "19 pixels, 65 letters on a line",
    place: ["Projects", "Inkwell press"],
    about: ["type"],
    days: 98,
    agent: "claude",
    said: "[19 pixels, and about 65 letters on a line]. I measured it against books I like.",
    answer: "Set. On a phone it goes down to 17 with the same proportions.",
  },
  {
    project: "inkwell-press",
    text: "Posts are written in Markdown with one sentence per line.",
    title: "One sentence per line",
    place: ["Projects", "Inkwell press"],
    about: ["writing"],
    days: 63,
    agent: "codex",
    said: "Don't join my lines. [One sentence per line], so the diffs stay readable.",
    answer: "The formatter now leaves line breaks alone.",
  },
  {
    project: "greenhouse-sensors",
    text: "Sensors wake every ten minutes. A battery has to last a whole season.",
    title: "Sensors wake every ten minutes",
    place: ["Projects", "Greenhouse"],
    about: ["battery"],
    days: 193,
    agent: "claude",
    said: "[Every ten minutes is enough, the battery has to last the season].",
    answer: "With ten minutes the estimate is 214 days. I put the calculation in the readme.",
  },
  {
    project: "greenhouse-sensors",
    text: "Soil probes drift. They are calibrated again every spring.",
    title: "Probes are calibrated every spring",
    place: ["Projects", "Greenhouse"],
    about: ["soil probe"],
    days: 118,
    agent: "claude",
    said: "Those numbers can't be right. [The probes drift, I calibrate them every spring].",
    answer: "The calibration page now shows the date of the last one and reminds you after a year.",
  },
  {
    project: "greenhouse-sensors",
    text: "The board is an ESP32-C6. The older C3 boards are retired.",
    title: "The board is an ESP32-C6",
    place: ["Projects", "Greenhouse"],
    about: ["hardware"],
    days: 47,
    agent: "claude",
    said: "You can drop the C3 code. [All boards are C6 now].",
    answer: "Removed the C3 target and 240 lines with it.",
    before: [
      {
        text: "The boards are ESP32-C3.",
        days: 270,
      },
    ],
  },
  {
    project: "greenhouse-sensors",
    text: "Readings are sent by radio to the shed, not over Wi-Fi.",
    title: "Readings go by radio, not Wi-Fi",
    place: ["Projects", "Greenhouse"],
    about: ["radio"],
    days: 85,
    agent: "codex",
    said: "There is no Wi-Fi that far out. [Everything goes by radio to the shed].",
    answer: "The packet is 22 bytes now, which leaves room for two more sensors.",
  },
  {
    project: "loopstation",
    text: "Latency below 12 milliseconds matters more than any feature.",
    title: "Latency stays under 12 milliseconds",
    place: ["Projects", "Loopstation"],
    about: ["latency"],
    days: 172,
    agent: "claude",
    said: "I can hear it. [Under 12 ms or it's not an instrument], features can wait.",
    answer: "Measured 9.4 ms on the MacBook after moving the mixing into the audio thread.",
  },
  {
    project: "loopstation",
    text: "Tested with a Scarlett 2i2 and a borrowed Launchpad.",
    title: "Tested with a Scarlett 2i2",
    place: ["Projects", "Loopstation"],
    about: ["hardware"],
    days: 104,
    agent: "claude",
    said: "For the record, [I test with the Scarlett 2i2 and Anton's Launchpad].",
    answer: "Good to know. The Launchpad sends note off as velocity 0, so I handle both.",
  },
  {
    project: "loopstation",
    text: "Loops are saved as WAV, never compressed.",
    title: "Loops are saved as WAV",
    place: ["Projects", "Loopstation"],
    about: ["files"],
    days: 78,
    agent: "claude",
    said: "[Always WAV], disk is cheap and my takes are not.",
    answer: "Loops are written as 24-bit WAV next to the project file.",
  },
  {
    project: "dotfiles",
    text: "The setup script must be safe to run twice.",
    title: "Setup is safe to run twice",
    place: ["How I work", "Tools"],
    about: ["setup"],
    days: 156,
    agent: "claude",
    said: "I will forget that I ran it. [It has to be safe to run twice].",
    answer: "Every step now checks first and says “already done”.",
  },
  {
    project: "dotfiles",
    text: "Uses Ghostty with the Berkeley Mono typeface.",
    title: "Ghostty with Berkeley Mono",
    place: ["How I work", "Tools"],
    about: ["terminal"],
    days: 37,
    agent: "claude",
    said: "[I'm on Ghostty now], the old terminal config can go.",
    answer: "Removed it and moved the colours over.",
    before: [
      {
        text: "Uses iTerm2 with JetBrains Mono.",
        days: 333,
      },
    ],
  },
  {
    project: "dotfiles",
    text: "Secrets are kept in 1Password and never in the repository.",
    title: "Secrets live in 1Password",
    place: ["How I work", "Tools"],
    about: ["secrets"],
    days: 140,
    agent: null,
  },
  {
    project: "contour",
    text: "Hill shading has the light from the north-west, as printed maps do.",
    title: "Light comes from the north-west",
    place: ["Projects", "Contour"],
    about: ["hill shading"],
    days: 126,
    agent: "claude",
    said: "It looks inside out. [Light from the north-west, like on a paper map].",
    answer: "Turned the light to 315 degrees. Valleys look like valleys again.",
  },
  {
    project: "contour",
    text: "Elevation comes from Lantmäteriet with a one metre grid.",
    title: "Heights come from Lantmäteriet",
    place: ["Projects", "Contour"],
    about: ["data"],
    days: 113,
    agent: "codex",
    said: "[Use the one metre grid from Lantmäteriet], the free one is too coarse for cliffs.",
    answer: "Imported Bohuslän first. It is 6 GB, so tiles are made on demand.",
  },
  {
    project: "contour",
    text: "Labels never cover a summit.",
    title: "Labels never cover a summit",
    place: ["Projects", "Contour"],
    about: ["labels"],
    days: 48,
    agent: "claude",
    said: "Two things: tiles are fine now, but [a label must never sit on top of a summit].",
    answer: "Summits are now blocked before any label is placed.",
  },
  {
    project: "recipe-box",
    text: "Recipes keep the words they were written in. Only amounts are converted.",
    title: "Recipes keep their own words",
    place: ["Projects", "Recipe box"],
    about: ["recipes"],
    days: 134,
    agent: "claude",
    said: "Those are my grandmother's words. [Convert the amounts, leave the text alone].",
    answer: "Only numbers with a unit are touched now.",
  },
  {
    project: "recipe-box",
    text: "A krm is one millilitre, a tsk five and a msk fifteen.",
    title: "Swedish measures: krm, tsk, msk",
    place: ["Projects", "Recipe box"],
    about: ["units"],
    days: 116,
    agent: "claude",
    said: "You are missing the Swedish ones: [krm is 1 ml, tsk 5, msk 15].",
    answer: "Added all three, and dl, which was missing too.",
  },
  {
    project: "tidemark-watch",
    text: "The watch shows one number: hours until the next low tide.",
    title: "One number on the watch",
    place: ["Projects", "Tidemark", "Watch app"],
    about: ["watch face"],
    days: 31,
    agent: "claude",
    said: "Less. [One number, the hours to the next low tide], nothing else on the watch.",
    answer: "Everything else moved behind a tap.",
  },
  {
    project: "tidemark-watch",
    text: "The watch refreshes at most four times an hour.",
    title: "Refreshes four times an hour at most",
    place: ["Projects", "Tidemark", "Watch app"],
    about: ["battery"],
    days: 18,
    agent: "claude",
    said: "[Four times an hour at the most], the battery graph was ugly.",
    answer: "It now plans the refresh around the tide itself, which is usually once.",
  },
  {
    project: "thesis-figures",
    text: "Figures must survive a black and white printer.",
    about: ["colours"],
    days: 224,
    agent: "claude",
    said: "My supervisor prints everything. [It has to work in black and white].",
    answer: "Lines now differ in dashes as well as in colour.",
  },
  {
    project: "thesis-figures",
    text: "All figures are 84 mm wide, the width of one column.",
    about: ["layout"],
    days: 219,
    agent: "claude",
    said: "[84 mm, that's one column], and the text inside at 8 points.",
    answer: "Set as the default size, so new figures get it as well.",
  },
  {
    project: "scratch",
    text: "Anything in scratch can be deleted after a month.",
    about: ["clean up"],
    days: 70,
    agent: null,
  },
];
/** Two computers replaced the same note while they were apart. */
const CONFLICT = {
  old: {
    project: "tidemark",
    text: "Offline charts cover 10 kilometres around a harbour.",
    about: ["offline", "charts"],
    days: 96,
  },
  sides: [
    {
      project: "tidemark",
      text: "Offline charts cover 25 kilometres around a harbour.",
      title: "Offline charts reach 25 kilometres",
      place: ["Projects", "Tidemark", "Charts"],
      about: ["offline", "charts"],
      days: 6,
      agent: "claude",
      said: "Ten is not enough to reach the next harbour. [Make the offline charts 25 kilometres].",
      answer: "Set to 25 kilometres. That is about 60 MB for each harbour.",
    },
    {
      project: "tidemark",
      text: "Offline charts cover the whole coast, in lower detail.",
      title: "Offline charts cover the whole coast",
      place: ["Projects", "Tidemark", "Charts"],
      about: ["offline", "charts"],
      days: 5,
      agent: "codex",
      computer: "air",
      said: "On the boat I noticed: [I'd rather have the whole coast in lower detail] than one sharp circle.",
      answer: "The whole coast takes 140 MB at that detail. I kept the harbours sharp.",
    },
  ],
};
/** Memories of the person, which nobody finds a conversation for. */
const PLAIN = [
  [
    "Projects/Tidemark/Tide data",
    "Tide data comes from SMHI",
    "Tidemark takes its tide data from the open SMHI service, never from scraped pages.",
    "SMHI",
    39,
    "claude",
    9,
  ],
  [
    "Projects/Tidemark",
    "Works fully offline",
    "Tidemark has to open and show the next three days without a connection.",
    "Offline",
    59,
    "codex",
    14,
  ],
  [
    "Projects/Tidemark/Anchor alarm",
    "Alarm must wake a phone on silent",
    "The anchor alarm has to sound when the phone is on silent, with the critical alert permission.",
    "iPhone 17",
    19,
    "opencode",
    6,
  ],
  [
    "Projects/Tidemark/Anchor alarm",
    "Radius starts at 30 metres",
    "A new anchor alarm starts with a radius of 30 metres.",
    "",
    24,
    "claude",
    1,
  ],
  [
    "Projects/Tidemark/Anchor alarm",
    "GPS every 20 seconds at night",
    "The anchor alarm asks for the place every 20 seconds, to save the battery at night.",
    "",
    21,
    "codex",
    2,
  ],
  [
    "Projects/Tidemark/Charts",
    "One curve, no second axis",
    "The tide curve never gets a second axis; wind has a strip of its own.",
    "Charts",
    32,
    "claude",
    5,
  ],
  [
    "Projects/Fernleaf shop",
    "No parcels below minus five",
    "Fernleaf holds back plants when it is colder than -5 °C where they go.",
    "",
    17,
    "claude",
    3,
  ],
  [
    "Projects/Fernleaf shop",
    "Emails sound like a gardener",
    "Emails from Fernleaf are short and sound like a gardener, not like a shop.",
    "Writing",
    49,
    "codex",
    2,
  ],
  [
    "Projects/Fernleaf shop",
    "Stock is counted on Sundays",
    "Ivar counts Fernleaf's stock on Sunday evenings; nothing is deployed then.",
    "Ivar",
    43,
    "claude",
    1,
  ],
  [
    "Projects/Kettle",
    "Config is TOML",
    "Kettle's settings are in kettle.toml, and never in YAML.",
    "",
    76,
    "opencode",
    2,
  ],
  [
    "Projects/Inkwell press",
    "Footnotes in the margin",
    "Inkwell shows footnotes in the margin on wide screens.",
    "",
    63,
    "codex",
    1,
  ],
  [
    "Projects/Inkwell press",
    "No tracking at all",
    "Inkwell has no analytics, no cookies and no fonts from other servers.",
    "Privacy",
    57,
    "claude",
    2,
  ],
  [
    "Projects/Greenhouse",
    "Pump never runs over two minutes",
    "The water pump stops after two minutes whatever the sensors say.",
    "",
    38,
    "opencode",
    2,
  ],
  [
    "How I work/Tools",
    "Zed, not VS Code",
    "Mara writes in Zed since the spring.",
    "",
    65,
    "codex",
    2,
  ],
  [
    "How I work/Testing",
    "Runs tests before saying done",
    "An agent runs the tests before it says that something is done.",
    "",
    44,
    null,
    16,
  ],
  [
    "How I work/Testing",
    "Real devices before a release",
    "Mara tries each release on a real old phone, not only in a simulator.",
    "iPhone 17",
    27,
    "opencode",
    5,
  ],
  [
    "How I work/Testing",
    "No mocks for the database",
    "Tests use a real SQLite file and no mock.",
    "",
    51,
    "claude",
    3,
  ],
  [
    "How I work/Writing",
    "Short and plain",
    "Mara wants short, plain sentences and no exclamation marks.",
    "",
    74,
    "codex",
    12,
  ],
  [
    "How I work/Git",
    "Squash, one commit per change",
    "Pull requests are squashed into one commit that says why.",
    "",
    59,
    null,
    8,
  ],
  [
    "How I work/Design",
    "Dark mode comes second",
    "Mara designs in light first and checks dark after.",
    "",
    14,
    "claude",
    1,
  ],
  [
    "Me/Must know",
    "Allergic to nuts",
    "Mara is allergic to nuts; recipes need another idea.",
    "Cooking",
    94,
    null,
    3,
  ],
  [
    "Me/Boat",
    "Sails a 1978 Albin Vega",
    "Mara's boat is an Albin Vega from 1978 called Skum.",
    "Tidemark",
    87,
    "opencode",
    4,
  ],
  [
    "Me/Boat",
    "Berth in Långedrag",
    "Skum lies in Långedrag from May to October.",
    "",
    86,
    "claude",
    1,
  ],
  [
    "People",
    "Ivar runs the plant shop",
    "Ivar is Mara's brother. He owns Fernleaf.",
    "Fernleaf shop",
    98,
    "codex",
    4,
  ],
  [
    "People",
    "Noor reviews the design",
    "Noor looks at each new screen of Tidemark.",
    "Tidemark",
    56,
    "claude",
    2,
  ],
  [
    "Work/Clinic app",
    "Two days a week",
    "Mara works Mondays and Tuesdays on an app for a clinic.",
    "",
    69,
    null,
    2,
  ],
  [
    "Work/Clinic app",
    "No real patients in tests",
    "Test data of the clinic app is always made up.",
    "Testing",
    47,
    "opencode",
    5,
  ],
  [
    "Work/Invoices",
    "Sent on the last weekday",
    "Mara sends invoices on the last weekday of the month.",
    "",
    32,
    "claude",
    1,
  ],
  [
    "Taste/Music",
    "Works to ambient, no lyrics",
    "Mara listens to ambient without words while working.",
    "",
    60,
    "codex",
    1,
  ],
  ["Taste/Cooking", "Vegetarian", "Mara is vegetarian and cooks at home.", "", 53, "claude", 7],
  [
    "Taste/Cooking",
    "Coffee without milk",
    "Mara drinks filter coffee without milk.",
    "",
    52,
    null,
    1,
  ],
  [
    "Taste/Books",
    "Reads sea stories",
    "Mara likes true stories about the sea.",
    "",
    48,
    "opencode",
    1,
  ],
  [
    "Devices & tools/iPhone 17",
    "The phone for daily use",
    "Mara's own phone is an iPhone 17.",
    "",
    36,
    "claude",
    2,
  ],
  [
    "Devices & tools/iPhone SE",
    "The old phone for tests",
    "An iPhone SE from 2020 is the slow phone for tests.",
    "Testing",
    35,
    "codex",
    4,
  ],
  [
    "Devices & tools/MacBook Air",
    "Has 16 GB, builds are slow",
    "Mara's MacBook Air has 16 GB; large builds run on the Mac mini.",
    "Mac mini",
    25,
    "claude",
    3,
  ],
  [
    "Devices & tools/Mac mini",
    "Runs the builds at night",
    "The Mac mini under the desk makes the nightly builds.",
    "Releases",
    23,
    null,
    2,
  ],
];
/** From before 0.2: nobody said yet where they belong. */
const UNSORTED = [
  ["The harbour office answers the phone between nine and eleven.", 97, "claude"],
  ["Ivar's birthday is on 14 March, and he likes books about birds.", 210, "claude"],
  ["Letters from the clinic go to Karin and not to the front desk.", 64, "codex"],
  ["The spare key of the boat is with Noor.", 152, null],
];
/** Everything that is saved, apart from the two that disagree. */
const ALL = [
  ...NOTES,
  ...PLAIN.map(([place, title, text, about, days, agent, used]) => ({
    project: null,
    text,
    title,
    place: place.split("/"),
    about: about ? about.split(", ") : [],
    days,
    agent,
    used,
  })),
  ...UNSORTED.map(([text, days, agent]) => ({
    project: null,
    text,
    about: [],
    days,
    agent,
  })),
];
/** Random numbers that are always the same for the same name. */
function seeded(name) {
  let state = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) state = Math.imul(state ^ name.charCodeAt(i), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** What the made-up memories of a very large memory are about, for each place. */
const SUBJECTS = {
  "Projects/Tidemark":
    "buoys, lighthouses, tide tables, currents, wind gusts, wave height, swell, ferry lanes, marinas, moorings, shallow water, bridges, locks, night colours, map tiles, zoom levels, routes, waypoints, logbook, sail plan, coast guard, radio channels, water temperature, air pressure, fog, storm warnings",
  "How I work":
    "naming, reviews, branches, comments, logging, refactoring, planning, estimates, meetings, screenshots, changelogs, code style, error handling, documentation, prompts, sketches, pairing, checklists",
  "Projects/Fernleaf shop":
    "bulbs, orchids, ferns, pots, soil mix, watering, winter care, gift wrap, discounts, refunds, invoices, parcels, pickup points, frost delays, newsletter, order numbers, sizes, bundles, stock alerts, wholesale",
  Me: "sleep, running, languages, travel, family, savings, garden, holidays, eyesight, school years, first jobs, swimming",
  "Projects/Kettle":
    "flags, exit codes, colours in the terminal, retries, log files, dry runs, plugins, Windows, Homebrew, man pages, aliases, time limits, parallel tasks, environment files, completions, warnings",
  Taste:
    "films, typefaces, tea, furniture, podcasts, magazines, bread, cheese, photography, jackets, board games, poetry, restaurants, colours",
  "Work/Clinic app":
    "appointments, reminders, waiting room, prescriptions, consent forms, translations, accessibility, audit log, staff accounts, phone calls, opening hours, lab results",
  "Projects/Inkwell press":
    "footnotes, drop caps, reading time, tags, archives, drafts, book covers, quotes, code samples, hyphens, page speed, link checks, paper sizes, guest posts",
  People:
    "Ivar, Noor, Elin, Jonas, Karin, Anton, neighbours, the sailing club, old colleagues, the landlord",
  "Projects/Greenhouse":
    "soil moisture, humidity, light sensors, solder joints, water pump, vents, mould, seedlings, solar panel, deep sleep, spare parts, wiring, enclosure",
  "Devices & tools":
    "router, printer, headphones, keyboard, camera, e-reader, backup disk, charger, monitor, soldering iron, label maker, sewing machine",
  "Projects/Recipe box":
    "sourdough, rye bread, soups, pickles, spices, oven heat, portions, allergies, shopping list, leftovers, jam jars",
  Work: "contracts, taxes, clients, office, hours, expenses, insurance, bookkeeping, proposals, late payments",
  "Projects/Loopstation":
    "drum loops, metronome, latency test, foot pedal, microphone, fade out, key changes, takes, mixing, bass line",
  "Projects/Contour":
    "peaks, ridges, rivers, forest edges, shading, print sizes, footpaths, huts, snow lines, lake depth, map folds",
};
/** Where the topics of a section can be split once more. */
const CORNERS = ["at home", "on the boat", "at the clinic", "in the shop"];
/** A title and a sentence that are true of all of them. */
const SENTENCES = [
  [(it) => `Jonas knows most about ${it}`, (it) => `Questions about ${it} go to Jonas first.`],
  [(it) => `Nightly tests for ${it}`, (it) => `Tests for ${it} run every night.`],
  [
    () => "Nothing changes before a release",
    (it) => `Nothing about ${it} changes in the last week.`,
  ],
  [(it) => `Real numbers for ${it}`, (it) => `Wants examples for ${it} with real numbers.`],
  [
    () => "On paper before anything is built",
    (it) => `Ideas for ${it} are collected on paper first.`,
  ],
  [() => "Shorter than one screen", (it) => `The page on ${it} stays shorter than one screen.`],
  [() => "Old work has its own folder", (it) => `Old work on ${it} is kept in its own folder.`],
  [() => "Names are in English", (it) => `Names for ${it} are in English everywhere.`],
  [() => "Drawn by hand and scanned", (it) => `Pictures of ${it} are drawn by hand and scanned.`],
  [() => "One small change at a time", (it) => `Prefers one small change at a time for ${it}.`],
  [() => "Mistakes are written down", (it) => `Mistakes in ${it} are written down with the date.`],
  [
    () => "First, what can go wrong",
    (it) => `Work on ${it} starts with a list of what can go wrong.`,
  ],
  [
    () => "The same words in app and help",
    (it) => `Uses the same words for ${it} in the app and the help.`,
  ],
  [() => "Read again each season", (it) => `What is said on ${it} is read again each season.`],
  [() => "New ideas wait until Monday", (it) => `New ideas about ${it} wait until Monday.`],
  [() => "Has to work offline", (it) => `Anything about ${it} has to work without a connection.`],
  [() => "A drawing with every plan", (it) => `Likes a drawing with every plan for ${it}.`],
  [() => "Can wait until the summer", (it) => `Decided that ${it} can wait until the summer.`],
  [() => "Noor looks at it last", (it) => `Noor looks at ${it} before anybody else sees it.`],
  [() => "Never on a Friday", (it) => `Nothing about ${it} is changed on a Friday.`],
  [() => "Costs less than fifty euros", (it) => `Spends at most fifty euros a year on ${it}.`],
  [() => "Two people have to agree", (it) => `Two people agree before ${it} changes.`],
  [() => "Kept for ten years", (it) => `Papers about ${it} are kept for ten years.`],
  [() => "Measured, not guessed", (it) => `Wants ${it} measured and not guessed.`],
];
const START = [
  (topic) => [
    [
      "person",
      `Something is off with ${topic}. It worked last week. Can you find out what changed?`,
    ],
    ["agent", `I'll look at the history of ${topic} first and then try to see it happen.`],
    [
      "agent",
      "Found it. A clean-up last Thursday changed the order of two steps, so the second one now works with old values. The test only covered the first call, which is why nothing failed.",
    ],
  ],
  (topic) => [
    ["person", `I'd like ${topic} to feel faster. Measure first, please.`],
    [
      "agent",
      `Measured ${topic} ten times on this machine:\n\n- First run: 840 ms\n- After that: 310 ms\n\nMost of it is one request that waits for another one it does not need.`,
    ],
    ["person", "Then let them run side by side."],
    ["agent", "Done. The first run is now 390 ms and later ones 120 ms. Nothing else changed."],
  ],
  (topic) => [
    ["person", `Can you explain how ${topic} works today? I have not touched it for months.`],
    [
      "agent",
      `In short: ${topic} reads its settings once, keeps the last good answer, and only asks again when that answer is too old.\n\nThree files matter. The first decides **when**, the second **what**, and the third draws the result.`,
    ],
    ["person", "And where would I change how long it is kept?"],
    ["agent", "One line in the first file:\n\n```ts\nconst KEEP = 6 * HOUR\n```"],
  ],
  (topic) => [
    ["person", `Let's rework ${topic}. It has grown three ways to do the same thing.`],
    [
      "agent",
      "I counted the callers. Two of the three are used once each, so they can go without anybody noticing.",
    ],
    ["person", "Good. Keep the shortest one."],
    [
      "agent",
      "That leaves 46 lines instead of 180. All tests pass, and I removed the two that only tested the old shape.",
    ],
  ],
];
const MIDDLE = [
  [
    ["person", "What happens when there is no connection?"],
    [
      "agent",
      "It shows the last answer with its age, and tries again when the network is back. Nothing blocks.",
    ],
  ],
  [
    ["person", "The name is confusing. What would you call it?"],
    [
      "agent",
      "I would name it after what the person gets, not after how it works. `nextTide` instead of `computeExtrema`.",
    ],
    ["person", "Yes, take that."],
  ],
  [
    ["person", "Is there a test for the empty case?"],
    [
      "agent",
      "There was none. I added one, and it failed: an empty list gave `NaN`. It now gives a dash.",
    ],
  ],
  [
    ["person", "Can you show me only the part that changed?"],
    [
      "agent",
      "```diff\n- if (list.length > 1) draw(list)\n+ if (list.length > 0) draw(list)\n```\n\nOne character, really.",
    ],
  ],
  [
    ["person", "I tried it on my phone and the text jumps when it loads."],
    [
      "agent",
      "The number arrives after the label, so the line grows. I gave it a fixed width with figures of the same size. It stands still now.",
    ],
  ],
  [
    ["person", "Why did you choose a map here and not a list?"],
    [
      "agent",
      "Because every reader looks things up by name. With a list each lookup walks through all of them, which was fine with 20 and is slow with 4,000.",
    ],
  ],
  [
    ["person", "Leave the old behaviour for people who already have an account."],
    [
      "agent",
      "Then the new one starts with accounts made from today. I wrote the date next to the check, so it can be removed later.",
    ],
  ],
  [
    ["person", "Run everything once more, please."],
    ["agent", "All 214 tests pass, in 6.2 seconds. The build is 3 KB smaller than before."],
  ],
  [
    ["person", "Could this go wrong at midnight?"],
    [
      "agent",
      "Yes. Between 23:00 and midnight the day was taken from London time. I now take it from the place itself, and added a test for the last Sunday in March.",
    ],
  ],
  [
    ["person", "That's more than I asked for. Only the first part, please."],
    ["agent", "Taken back. What is left is the first part, in 12 lines."],
  ],
  [
    ["person", "Does it work with a screen reader?"],
    [
      "agent",
      "The button had no name. It now says what it does, and the change is announced once.",
    ],
  ],
  [
    ["person", "Write down why, so I don't undo this in a year."],
    [
      "agent",
      "Added two lines above the function: what goes wrong without it, and when it can be removed.",
    ],
  ],
];
const END = [
  [
    ["person", "Nice. Commit it."],
    ["agent", "Committed. The working tree is clean."],
  ],
  [
    ["person", "Good, that's it for today."],
    ["agent", "All saved. The next step would be the two cases we wrote down."],
  ],
  [
    ["person", "Perfect, thank you."],
    ["agent", "You're welcome."],
  ],
];
/** A believable conversation about a topic. `extra` is what a note was taken from, and lands in the middle. */
function talk(topic, random, extra) {
  const pick = (from) => from[Math.floor(random() * from.length)];
  const middle = [...MIDDLE].sort(() => random() - 0.5).slice(0, 2 + Math.floor(random() * 7));
  middle.splice(Math.ceil(middle.length / 2), 0, ...extra);
  return [pick(START)(topic), ...middle, pick(END)].flat();
}
const VERBS = [
  "Fix",
  "Speed up",
  "Rework",
  "Test",
  "Tidy up",
  "Look into",
  "Explain",
  "Improve",
  "Simplify",
  "Finish",
  "Measure",
  "Try a new take on",
];
const DAY$3 = 864e5;
const MINUTE$3 = 6e4;
const PRO = {
  id: "computer-pro",
  name: "MacBook Pro",
  waits: false,
  old: false,
};
const AIR = {
  id: "computer-air",
  name: "MacBook Air",
  waits: false,
  old: false,
};
const MINI = {
  id: "computer-mini",
  name: "Mac mini",
  waits: false,
  old: false,
};
/** No other computer has heard of this one. */
const STRANGER = {
  id: "computer-stranger",
  name: "Mac",
  waits: false,
  old: false,
};
const idOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 26);
const projectId = (name) => idOf(`project ${name}`);
const repository = (name) => (name === "scratch" ? name : `github.com/maralind/${name}`);
const unquoted = (said) => said.replace(/[[\]]/g, "");
const quoted = (said) => /\[(.+?)\]/.exec(said)[1];
const capital = (text) => text[0].toUpperCase() + text.slice(1);
/** 500 sessions and some 100 memories, the same every time apart from the dates, which end today. */
function madeUpMemory(now$1 = now()) {
  const random = seeded("vixi-memory demo");
  const seeds = [...ALL, ...CONFLICT.sides];
  const sessions = PROJECTS.flatMap(([project, number, topics], order) => {
    const waiting = seeds
      .filter((seed) => seed.project === project && seed.said)
      .sort((a, b) => a.days - b.days);
    if (order === 0) waiting.push(...seeds.filter((seed) => seed.project === null && seed.said));
    waiting.sort((a, b) => a.days - b.days);
    return makeSessions(repository(project), number, topics, waiting, order, random, now$1);
  });
  const notes = seeds.flatMap((seed) => makeNotes(seed, sessions, now$1));
  const { old } = CONFLICT;
  const replaced = makeNotes(
    {
      ...old,
      agent: "claude",
    },
    sessions,
    now$1,
  )[0];
  for (const side of CONFLICT.sides)
    notes.find((note) => note.text === side.text).replaces = [replaced.id];
  return {
    sessions,
    notes: [...notes, replaced],
  };
}
function makeSessions(project, number, topics, waiting, order, random, now) {
  const titles = VERBS.flatMap((verb) => topics.map((topic) => [`${verb} ${topic}`, topic])).sort(
    () => random() - 0.5,
  );
  const span = 330 - order * 12;
  const quiet = [0, 0, 3, 8, 2, 14, 30, 20, 45, 6, 130, 60][order];
  const days = Array.from({ length: number }, () => quiet + (span - quiet) * random() ** 1.6);
  waiting.forEach((seed, i) => (days[i] = seed.days));
  return days
    .map((ago, i) => {
      const [title, topic] = titles[i % titles.length];
      const seed = waiting[i];
      const lines = talk(
        topic,
        random,
        seed
          ? [
              [
                ["person", unquoted(seed.said)],
                ["agent", seed.answer],
              ],
            ]
          : [],
      );
      const agent =
        seed?.agent ??
        (random() < 0.68
          ? "claude"
          : random() < 0.85
            ? "codex"
            : i % 3
              ? "opencode"
              : "antigravity");
      const started =
        now -
        ago * DAY$3 -
        (4 + lines.length) * 4 * MINUTE$3 -
        random() * 5 * 60 * MINUTE$3 * Math.min(1, ago);
      const session = idOf(`${project} ${title} ${i}`);
      let said = started;
      const messages = lines.map(([who, text], n) => {
        said += (0.5 + random() * 4) * MINUTE$3;
        return {
          id: idOf(`${session} ${n}`),
          session,
          who,
          said: Math.round(said),
          text,
          hidden: false,
        };
      });
      return {
        id: session,
        agent,
        native: session.slice(0, 12),
        project,
        title: capital(title),
        started: Math.round(started),
        last: messages.at(-1).said,
        messages: messages.length,
        computer: seed?.computer === "air" || random() < 0.2 ? AIR.id : PRO.id,
        hidden: false,
        talk: messages,
      };
    })
    .sort((a, b) => b.started - a.started);
}
/** A note and the ones it replaced. */
function makeNotes(seed, sessions, now) {
  const project = seed.project && repository(seed.project);
  const words = seed.said && unquoted(seed.said);
  const source = words
    ? sessions.flatMap((session) => session.talk).find((message) => message.text === words)
    : void 0;
  const computer = seed.computer === "air" ? AIR.id : PRO.id;
  const { about, title = null, place = null } = seed;
  const shared = {
    title,
    place,
    about,
    project,
    computer,
    hidden: false,
    used: null,
  };
  const earlier = (seed.before ?? []).map((old) => ({
    ...shared,
    id: idOf(`note ${old.text}`),
    text: old.text,
    quote: null,
    source: null,
    agent: "claude",
    made: now - old.days * DAY$3,
    confirmed: true,
    accepted: false,
    replaces: [],
  }));
  earlier.forEach((note, i) => (note.replaces = earlier[i + 1] ? [earlier[i + 1].id] : []));
  return [
    {
      ...shared,
      id: idOf(`note ${seed.text}`),
      text: seed.text,
      quote: seed.said ? quoted(seed.said) : null,
      source: source?.id ?? null,
      agent: seed.agent ?? null,
      made: source ? source.said + MINUTE$3 : now - seed.days * DAY$3,
      confirmed: seed.confirmed ?? true,
      accepted: seed.accepted ?? false,
      used: usesOf(seed, now),
      replaces: earlier[0] ? [earlier[0].id] : [],
    },
    ...earlier,
  ];
}
/** Some are used often, some long ago, and some never. */
function usesOf({ text, confirmed, days, used }, now) {
  const random = seeded(text);
  const some = confirmed === false ? 0 : Math.floor(16 * random() ** 3);
  const times = used ?? some;
  return times
    ? {
        times,
        at: now - Math.min(days, 80 * random() ** 2) * DAY$3,
      }
    : null;
}
/** What the program works out from the uses, their age and the approval. */
function strengthOf({ used, made, confirmed }, now$2 = now()) {
  const fresh = (at) => 0.5 ** ((now$2 - at) / DAY$3 / 60);
  const uses = used ? 0.1 + 0.5 * Math.min(1, Math.log2(1 + used.times) / 4.5) : 0;
  const strength = used ? uses + 0.35 * fresh(used.at) : 0.3 * fresh(made);
  return Math.round(100 * Math.min(1, strength + (confirmed ? 0.05 : 0))) / 100;
}
function allSubjects(isDeep) {
  const lists = Object.entries(SUBJECTS).map(([place, names]) => {
    const flat = names.split(", ").map((name) => ({
      name,
      place: [...place.split("/"), capital(name)],
    }));
    if (!isDeep || place.includes("/")) return flat;
    const deep = CORNERS.flatMap((corner) =>
      flat.map((one) => ({
        name: `${one.name} ${corner}`,
        place: [...one.place, capital(corner)],
      })),
    );
    return [...flat, ...deep];
  });
  const longest = Math.max(...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? [])).flat();
}
/** So many memories, made up from a few sentences when Mara has not enough. */
function memoryOf(number, now$3 = now()) {
  const memory = madeUpMemory(now$3);
  const replaced = new Set(memory.notes.flatMap((note) => note.replaces));
  const [old, live] = [
    memory.notes.filter((note) => replaced.has(note.id)),
    memory.notes.filter((note) => !replaced.has(note.id)),
  ];
  const step = Math.max(1, live.length / number);
  if (step > 1) {
    const some = Array.from({ length: number }, (_, i) => live[Math.floor(i * step)]);
    return {
      ...memory,
      notes: some.map((note) => ({
        ...note,
        replaces: [],
      })),
    };
  }
  const missing = number - live.length;
  const subjects = allSubjects(missing > 1800)
    .slice(0, Math.ceil(missing / 8))
    .map((subject) => ({
      ...subject,
      most: 1 + Math.ceil(seeded(subject.name)() ** 1.2 * (SENTENCES.length - 1)),
    }));
  const made = SENTENCES.flatMap(([title, say], round) =>
    subjects
      .filter(({ most }) => round < most)
      .map((subject) => ({
        ...subject,
        title: title(subject.name),
        text: say(subject.name),
      })),
  )
    .slice(0, missing)
    .map(({ place, name, title, text }, i) => {
      const seed = {
        project: null,
        text,
        about: [],
        days: 3 + ((i * 7) % 400),
        used: void 0,
      };
      const like = live[i % live.length];
      return {
        ...like,
        id: idOf(`more ${text}`),
        title: capital(title),
        text,
        place,
        about: i % 9 ? [] : [subjects[(i * 7) % subjects.length].name],
        project: null,
        quote: null,
        source: null,
        made: now$3 - seed.days * DAY$3,
        confirmed: like.confirmed || like.accepted || name.length % 2 === 0,
        used: usesOf(seed, now$3),
        replaces: [],
      };
    });
  return {
    ...memory,
    notes: [...live, ...made, ...old],
  };
}
const FAMILIES = [
  ["package", "packages", "manager", "npm", "yarn", "pnpm", "install", "dependency"],
  ["terminal", "shell", "ghostty", "console"],
  ["alarm", "anchor", "drift"],
  ["deploy", "release", "releases", "publish", "ship", "ships"],
  ["testers", "beta", "builds", "testing"],
  ["battery", "power", "season"],
  ["payments", "pay", "klarna", "cards", "swish"],
  ["units", "feet", "centimetres", "metres", "knots"],
];
const SMALL = new Set(
  "a an and are do does for how i in is it my of on or the to use uses we what when where which who with".split(
    " ",
  ),
);
function alike(words) {
  const meant = words.filter((word) => !SMALL.has(word));
  const family = FAMILIES.filter((words) => words.some((word) => meant.includes(word))).flat();
  return [.../* @__PURE__ */ new Set([...meant, ...family])];
}
/** What an agent wants to change in Mara's memory, made of what is there now. */
function askedOf(live, kind) {
  const id = (title) => live.find((note) => note.title === title).id;
  if (kind === "one")
    return {
      why: "The wind is in knots from now on",
      changes: [
        {
          from: [id("Wind in metres per second")],
          to: [
            {
              title: "Wind in knots",
              text: "The wind overlay uses knots. Metres per second are a setting.",
            },
          ],
        },
      ],
    };
  if (kind === "many")
    return {
      why: "Every project gets the same few topics, so that each rule stands in one place and is said once, in plain words and without the name of the project in it",
      changes: live.slice(0, 64).map(({ id, text, title, place }, i) => {
        if (i % 4 === 0)
          return {
            from: [id],
            to: [
              {
                text: `${text} ${"This holds on every computer. ".repeat((i % 3) * 5 || 1)}`.trim(),
                title,
              },
            ],
          };
        if (i % 9 === 0)
          return {
            from: [id],
            to: [],
          };
        return {
          from: [id],
          to: [{ place: [place[0], "Rules"].join("/") }],
        };
      }),
    };
  return {
    why: "Tidemark is now called Seamark",
    topics: [
      {
        from: "Projects/Tidemark",
        to: "Projects/Seamark",
      },
    ],
    changes: [
      {
        from: [id("Works fully offline"), id("Works with no signal at all")],
        to: [
          {
            title: "Works without a connection",
            text: "Seamark has to open, show the next three days and keep the anchor alarm without a connection.",
            place: "Projects/Seamark",
          },
        ],
      },
      {
        from: [id("Tide data comes from SMHI"), id("Tide times are cached for six hours")],
        to: [
          {
            title: "Tide data from SMHI, kept six hours",
            text: "Seamark takes its tide data from the open SMHI service, never from scraped pages, and caches it for six hours.",
            place: "Projects/Seamark/Tide data",
          },
        ],
      },
      {
        from: [id("Wind in metres per second")],
        to: [
          {
            title: "Wind in knots",
            text: "The wind overlay uses knots. Metres per second are a setting.",
            place: "Projects/Seamark",
          },
        ],
      },
      {
        from: [id("Noor reviews the design")],
        to: [{ text: "Noor looks at each new screen of Seamark." }],
      },
      {
        from: [id("Version 3 ships before 1 May")],
        to: [],
      },
      ...["Low tide is amber, never red", "Old forecasts are grey, with their age"].map(
        (title) => ({
          from: [id(title)],
          to: [{ place: "Projects/Seamark/Charts" }],
        }),
      ),
      ...["Search ignores accents", "Opens on the last harbour"].map((title) => ({
        from: [id(title)],
        to: [{ place: "Projects/Seamark/Harbours" }],
      })),
    ],
  };
}
const DAY$2 = 864e5;
const topicId = (place) => place.join("/").toLowerCase();
const placeOf = (way) => way.split("/").map((name) => name.trim());
const isUnder = (place, topic) => `${topicId(place)}/`.startsWith(`${topicId(topic)}/`);
const seen = ({ id, title, place, text, confirmed, accepted, about }) => {
  return {
    id,
    title,
    place,
    text,
    state: confirmed ? "approved" : accepted ? "shown" : "waiting",
    about,
  };
};
/** What agents changed, and how the map was before each larger change. */
var Plans = class {
  ground;
  plans = [];
  saved = [];
  /** What a plan found when it was done, and what it left, to undo it. */
  found = /* @__PURE__ */ new Map();
  constructor(ground) {
    this.ground = ground;
  }
  one(id) {
    const plan = this.plans.find((one) => one.id === id);
    return plan && this.now(plan);
  }
  /** One of these changes is done at once, and one undo takes it back. */
  make({ why, topics = [], changes = [] }, agent = "claude") {
    const live = this.ground.live();
    const id = idOf(`plan ${this.plans.length} ${why}`);
    const moved = topics.map(({ from, to }, i) => {
      return {
        n: i + 1,
        kind: "topic",
        before: [],
        after: [],
        ...ALONE,
        from: placeOf(from),
        to: placeOf(to),
      };
    });
    const others = changes.map(({ from = [], to = [] }, i) => {
      const before = from.map((id) => seen(live.find((note) => note.id === id)));
      const after = to.map((one) => {
        const [first] = before;
        const own = one.place ? placeOf(one.place) : first.place;
        const text = one.text ?? first.text;
        const about = one.about ?? first?.about ?? [];
        return {
          id:
            before.length !== 1 || to.length !== 1 || one.text !== void 0
              ? idOf(`${id} ${text}`)
              : first.id,
          title: one.title ?? first?.title ?? text,
          place: own,
          text,
          about,
        };
      });
      return {
        n: moved.length + i + 1,
        kind: kindOf(before, to),
        before,
        after,
        ...ALONE,
      };
    });
    const named = new Set(others.flatMap(({ before }) => before.map(({ id }) => id)));
    const rest = live.filter(({ id }) => !named.has(id));
    const groups = [...moved, ...others].map((one) => {
      if (one.from) {
        const also = rest
          .filter((note) => isNamed(note, one))
          .map((note) => ({
            ...seen(note),
            about: renamed(note.about, one.from, one.to),
            goes: false,
          }));
        return {
          ...one,
          count: rest.filter(({ place }) => isUnder(place, one.from)).length,
          also,
        };
      }
      const behind = one.kind === "move" ? [] : this.behind(one);
      const also = rest
        .filter(({ id }) => behind.includes(id))
        .map((note) => ({
          ...seen(note),
          goes: true,
        }));
      return {
        ...one,
        also,
      };
    });
    for (const [i, one] of [...groups.entries()].reverse()) {
      const near = groups.slice(i + 1).filter((later) => needs(later, one));
      one.with = [...new Set(near.flatMap(({ n, with: more }) => [n, ...more]))].sort(
        (a, b) => a - b,
      );
    }
    const plan = {
      id,
      agent,
      at: now(),
      why: why ?? null,
      state: "applied",
      mark: "",
      counts: countsOf(groups),
      groups,
    };
    this.plans.unshift(plan);
    this.apply(plan);
    return this.now(plan);
  }
  apply({ id, why, agent, groups }) {
    const before = structuredClone(this.ground.stored);
    if (isSeveral(groups)) this.save(why ? `Before “${why}”` : "Before a change");
    const { stored } = this.ground;
    const places = new Map(this.ground.live().map(({ id, place }) => [id, place]));
    for (const { from, to } of groups)
      for (const note of stored) {
        const place = note.place ?? places.get(note.id);
        if (!from || !to) continue;
        if (place && isUnder(place, from)) note.place = [...to, ...place.slice(from.length)];
        note.about = renamed(note.about, from, to);
      }
    for (const { kind, before, after } of groups) {
      if (kind === "topic") continue;
      const old = before.map(({ id }) => stored.find((note) => note.id === id));
      if (kind === "move") {
        const { title, place, about } = after[0];
        Object.assign(old[0], {
          title,
          place,
          about,
          changed: String(now()),
        });
        continue;
      }
      after.forEach((one) => {
        const like = old[0] ?? stored[0];
        const replaces = old.slice(0, 1).map(({ id }) => id);
        const made = {
          made: now(),
          agent,
          replaces,
        };
        stored.push({
          ...like,
          ...one,
          ...made,
          confirmed: true,
          hidden: false,
          quote: null,
          source: null,
        });
      });
      const gone = after.length && kind !== "split" ? old.slice(1) : old;
      for (const one of gone) {
        one.hidden = true;
        gone.push(...stored.filter(({ id }) => one.replaces.includes(id)));
      }
    }
    this.found.set(id, {
      before,
      after: structuredClone(stored),
    });
  }
  /** What would be taken back of a plan that was done, and what was changed since and stays. */
  left(id, groups) {
    const [before, after, now] = [...Object.values(this.found.get(id)), this.ground.stored].map(
      (notes) => new Map(notes.map((note) => [note.id, note])),
    );
    const isSame = (id) => JSON.stringify(now.get(id)) === JSON.stringify(after.get(id));
    return {
      before,
      after,
      now,
      isSame,
      groups: groups.map((group) => {
        const ids = [...group.before, ...group.after].map(({ id }) => id);
        return {
          group: {
            ...group,
            outdated: !group.undone && !ids.every(isSame),
          },
          ids,
        };
      }),
    };
  }
  /** Takes back all that is left, or these groups and what needs them. What was changed since stays. */
  undo(id, wanted) {
    const { before, after, now, isSame, groups } = this.left(id, this.one(id).groups);
    const named = groups
      .filter(({ group }) => wanted?.includes(group.n))
      .flatMap(({ group: one }) => [one.n, ...one.with]);
    const isMeant = ({ n, undone }) => !undone && (!wanted || named.includes(n));
    const stays = new Set(
      groups.flatMap(({ group, ids }) => (!isMeant(group) || group.outdated ? ids : [])),
    );
    const topics = groups.flatMap(({ group }) => (isMeant(group) && group.to ? [group.to] : []));
    if (
      isSeveral(groups.flatMap(({ group }) => (isMeant(group) && !group.outdated ? [group] : [])))
    )
      this.save("Before an undo");
    const mine = new Set(
      groups.flatMap(({ group, ids }) => (isMeant(group) ? [...ids, ...this.behind(group)] : [])),
    );
    const isMine = ({ id, place }) =>
      !wanted || mine.has(id) || (place && topics.some((topic) => isUnder(place, topic)));
    this.ground.stored = [...now.values()].flatMap((note) => {
      if (stays.has(note.id) || !after.has(note.id) || !isSame(note.id) || !isMine(note))
        return [note];
      return before.get(note.id) ?? [];
    });
    const all = groups.map(({ group }) => ({
      ...group,
      undone: group.undone || (isMeant(group) && !group.outdated),
    }));
    const isOver = all.every(({ undone, outdated }) => undone || outdated);
    const plan = this.plans.find((one) => one.id === id);
    Object.assign(plan, {
      state: isOver ? "undone" : "applied",
      groups: all,
    });
  }
  /** What was changed since is outdated. */
  now(plan) {
    const { id, state } = plan;
    if (state === "undone") return plan;
    const groups = this.left(id, plan.groups).groups.map(({ group }) => group);
    return {
      ...plan,
      groups,
      mark: markOf([id, groups]),
    };
  }
  /** What these had replaced. Of that an approved one can still stand, until something approved takes its place. */
  behind({ before }) {
    const oldOf = (id) => this.ground.stored.find((note) => note.id === id)?.replaces ?? [];
    const line = before.flatMap(({ id }) => oldOf(id));
    for (const id of line) line.push(...oldOf(id).filter((old) => !line.includes(old)));
    return line;
  }
  get checkpoints() {
    return this.saved.map(({ notes: _, ...one }) => one);
  }
  save(why, at = now(), notes = structuredClone(this.ground.stored)) {
    const id = idOf(`checkpoint ${this.saved.length} ${at}`);
    const gone = new Set(notes.flatMap(({ replaces }) => replaces));
    const memories = notes.filter((note) => !note.hidden && !gone.has(note.id)).length;
    this.saved.unshift({
      id,
      at,
      why,
      memories,
      notes,
    });
    return id;
  }
  /** Two from before this window was opened. */
  addOld() {
    for (const [why, days] of [
      ["The shop has one place for shipping", 41],
      ["Watch app goes into Tidemark", 12],
    ]) {
      const at = now() - days * DAY$2;
      const notes = structuredClone(this.ground.stored.filter(({ made }) => made < at));
      for (const note of notes) {
        if (note.place?.[2] === "Watch app") note.place = ["Projects", "Watch app"];
        if (days > 40 && note.place?.[2] === "Shipping") note.place = ["Projects", "Fernleaf shop"];
      }
      this.save(`Before “${why}”`, at, notes);
    }
  }
  wayBack(id) {
    const then = this.saved.find((one) => one.id === id);
    if (!then) return;
    const live = this.ground.live();
    const gone = new Set(then.notes.flatMap(({ replaces }) => replaces));
    const places = new Map(live.map((note) => [note.id, note]));
    const was = then.notes
      .filter((note) => !note.hidden && !gone.has(note.id))
      .map((note) => {
        const now = places.get(note.id);
        const title = note.title ?? now?.title ?? note.text;
        return {
          ...note,
          title,
          place: note.place ?? now?.place ?? ["Unsorted"],
        };
      });
    const found = {
      back: [],
      change: [],
      goes: [],
      since: [],
      stays: [],
      mark: "",
    };
    const known = new Set(was.map(({ id }) => id));
    for (const note of was) {
      const now = places.get(note.id);
      const newer = live.filter(({ replaces }) => replaces.some((old) => old.id === note.id));
      for (const { id } of newer) known.add(id);
      const isOwn = newer.some(({ agent }) => agent === null);
      found[isOwn ? "stays" : "goes"].push(...newer.map(seen));
      if (isOwn) continue;
      if (!now) found.back.push(seen(note));
      else if (differs(seen(now), seen(note)))
        found.change.push({
          now: seen(now),
          then: seen(note),
        });
    }
    found.since = live.filter(({ id }) => !known.has(id)).map(seen);
    found.mark = markOf(found);
    return found;
  }
  goBack(id, without) {
    const { goes, since, stays } = this.wayBack(id);
    const { notes } = this.saved.find((one) => one.id === id);
    const before = this.save("Before going back");
    const kept = new Set(
      [...since.filter((one) => !without.includes(one.id)), ...stays].map(({ id }) => id),
    );
    const gone = /* @__PURE__ */ new Set([...without, ...goes.map(({ id }) => id)]);
    const had = new Set(notes.map((note) => note.id));
    this.ground.stored = [
      ...structuredClone(notes),
      ...this.ground.stored
        .filter((note) => !had.has(note.id))
        .map((note) => ({
          ...note,
          hidden: kept.has(note.id) ? false : gone.has(note.id) || note.hidden,
        })),
    ];
    return before;
  }
};
const ALONE = {
  also: [],
  with: [],
  undone: false,
  outdated: false,
};
/** One change has its own way back. The map is kept before several. */
const isSeveral = (groups) =>
  groups.length > 1 ||
  groups.some(({ count = 0, also }) => count + also.filter(({ goes }) => !goes).length > 1);
/** Whether it changed the same memories after that one, or is in the topic that got its name with that one. */
function needs({ before, after }, one) {
  const ids = [...one.before, ...one.after, ...one.also].map(({ id }) => id);
  return (
    [...before, ...after].some(({ id }) => ids.includes(id)) ||
    (one.kind === "topic" &&
      (before.some(({ place }) => isUnder(place, one.from)) ||
        after.some(({ place }) => isUnder(place, one.to))))
  );
}
/** Another one as soon as anything in it is something else. */
const markOf = (what) => idOf(JSON.stringify(what)).slice(0, 12);
const differs = (a, b) =>
  a.title !== b.title ||
  topicId(a.place) !== topicId(b.place) ||
  String(a.about) !== String(b.about);
const isName = (a, b) => a.toLowerCase() === b.toLowerCase();
/** What is about a topic names it as it is called then. */
const renamed = (about, from, to) =>
  about.map((name) => (isName(name, from.at(-1)) ? to.at(-1) : name));
/** Whether a memory from elsewhere gets another name in what it is about. */
const isNamed = ({ about, place }, { from, to }) =>
  !isUnder(place, from) && String(renamed(about, from, to)) !== String(about);
function kindOf(before, to) {
  if (!before.length) return "add";
  if (!to.length) return "forget";
  if (before.length > 1) return "merge";
  if (to.length > 1) return "split";
  return to[0].text === void 0 ? "move" : "reword";
}
function countsOf(groups) {
  const also = groups.flatMap(({ also }) => also);
  const sum = (of) => groups.reduce((sum, group) => sum + of(group), also.length);
  return {
    before: sum(({ before, count = 0 }) => before.length + count),
    after:
      sum(({ after, count = 0 }) => after.length + count) - also.filter(({ goes }) => goes).length,
  };
}
const MINUTE$2 = 6e4;
const DAY$1 = 864e5;
/** Two computers made themselves the owner, and the new words of this one are not on paper yet. */
const STOPPED = {
  on: false,
  owner: true,
  routes: [],
  hasWords: true,
  recoverySaved: false,
  wordsWait: true,
  stopped: "twoOwners",
  problems: [
    "Two computers made different lists of who shares this memory. Sharing stopped. On the computer that you want to keep as the owner, bring the memory back with its recovery words. If this stays here after that, add this computer again with a code.",
  ],
};
/** The folder with the keys came from an old backup. The owner's still has the recovery words. */
const restored = (owner) => ({
  on: false,
  owner,
  computers: [],
  routes: [],
  hasWords: owner,
  recoverySaved: false,
  stopped: "restored",
  problems: [
    "Sharing stopped here, because the folder with its keys does not fit the memory on this computer. Most likely one of them came from an old backup. Everything you had is still here.",
  ],
  known: [],
  former: [],
  removed: [],
  newOwner: null,
  wordsWait: false,
});
const former = (id, name, more) => ({
  id,
  name,
  had: false,
  notes: 0,
  sessions: 0,
  erasures: 0,
  files: 0,
  ...more,
});
const way = (kind, label, more) => ({
  id: `route-${label}`,
  kind,
  label,
  ok: now() - 3 * MINUTE$2,
  error: null,
  busy: false,
  by: null,
  only: [],
  ...more,
});
/** Everything that can be the matter at once, in the words of the program. */
const manyTroubles = () => ({
  on: true,
  owner: true,
  hasWords: true,
  recoverySaved: true,
  computers: [
    {
      ...PRO,
      you: true,
      owner: true,
      seen: now(),
      waits: false,
    },
    {
      ...AIR,
      you: false,
      owner: false,
      seen: now() - 41 * MINUTE$2,
      waits: false,
    },
    {
      ...MINI,
      you: false,
      owner: false,
      seen: now() - 9 * DAY$1,
      waits: true,
    },
  ],
  routes: [
    way("git", "GitHub", { busy: true }),
    way("folder", "Syncthing: Shared notes of the harbour office", {
      only: [MINI.name],
      ok: now() - 5 * DAY$1,
      error: {
        text: "Your files get no further than this folder: No space left on device.",
        help: "Nothing is lost. Sharing goes on by itself when the cloud drive takes files again.",
        needs: null,
      },
    }),
    way("s3", "vixi-memory at storage.example", {
      ok: null,
      error: {
        text: "This computer's clock is wrong.",
        help: "Set the time, then try again.",
        needs: null,
      },
    }),
    way("tailscale", "Tailscale", { ok: null }),
  ],
  problems: [
    "12 files in OneDrive cannot be read yet. What is in them may be missing here.",
    "A newer version of Vixi Memory shares here too. Update Vixi Memory on this computer.",
    "Google Drive loses files. Choose another place.",
    "4 things that MacBook Air wrote are left out here, because they are not valid.",
    "MacBook Air stopped sharing here and may still have what you erased last.",
    "1 text is too long to share, so it is only on this computer.",
    "This computer and Mac mini have no way in common, also not through another computer. Use the same place on both.",
    "Dropbox does not answer, so the others there do not know yet that this computer left. Vixi Memory tries again by itself.",
    "iCloud Drive has not answered since you stopped using it. An old copy of this memory may still be there.",
  ],
  former: [
    former("computer-studio", "Mac Studio", {
      had: true,
      notes: 1,
    }),
    former("computer-old", "ThinkPad", { files: 1 }),
  ],
});
/** Two memories that the same words open, and neither is whole. */
function twoMemories() {
  const [pro, air, mini] = [PRO, AIR, MINI].map((one) => ({
    ...one,
    you: false,
    owner: false,
    waits: false,
  }));
  return [
    {
      vault: "vault",
      computers: [
        {
          ...pro,
          owner: true,
          seen: now() - 3 * DAY$1,
        },
        {
          ...air,
          seen: now() - 4 * DAY$1,
        },
      ],
      sessions: 500,
      notes: 58,
      missing: [
        "3 files in Google Drive cannot be read yet. What is in them may be missing here.",
        "The git server cannot be reached.",
      ],
    },
    {
      vault: "vault-2",
      computers: [
        {
          ...mini,
          owner: true,
          seen: now() - 400 * DAY$1,
        },
      ],
      sessions: 1,
      notes: 0,
      missing: [],
    },
  ];
}
/** A computer without git, that is not signed in to Tailscale, with three programs that bring folders to others. */
function fewWays([git, folder, tailscale, bucket]) {
  const choice = (label, value) => ({
    label,
    value: `/home/mara/${value}`,
  });
  const choices = [
    choice("Google Drive", "Google Drive"),
    choice("OneDrive", "OneDrive"),
    choice("Syncthing: Shared notes of the harbour office", "Shared notes of the harbour office"),
  ];
  return [
    {
      ...git,
      ready: false,
      detail: "Git is not installed.",
      help: "Get it from git-scm.com.",
    },
    {
      ...folder,
      detail: choices.map(({ label }) => label).join(", "),
      choices,
    },
    {
      ...tailscale,
      ready: false,
      choices: [],
      detail: "Tailscale is not connected.",
      help: "Open Tailscale and sign in.",
    },
    bucket,
  ];
}
const MINUTE$1 = 6e4;
const DAY = 864e5;
const APP = "github.com/maralind/tidemark";
/** It was removed, and what was written on it is still here. */
const THINKPAD = {
  id: "computer-thinkpad",
  name: "ThinkPad",
};
/** Nobody knows any more what this one was called. */
const NAMELESS = "4bjeq2skfl1boputqrulfle2dk";
const LONG = `The release goes like this. ${"First the changelog, then the tag, then the build, then the notes for people. ".repeat(12)}`;
const FIRST_LINE =
  "## Please run `just release` for the harbour page, and then tell me everything about what has changed in it.";
const PORTS =
  "Marstrand, Smögen, Grebbestad, Fjällbacka, Käringön, Gullholmen, Lysekil, Strömstad, Öckerö, Donsö".split(
    ", ",
  );
const STORIES = [
  "showers close at ten",
  "fuel only until four in the afternoon",
  "moor on the east side",
  "the bakery opens at seven",
  "shallow behind the pier",
  "call ahead in July",
  "good shelter from the west",
];
/** What every real memory has sooner or later, and a tidy one never. */
function addOdd({ sessions, notes }, now) {
  const note = (text, days, more = {}) => ({
    id: idOf(`odd ${text}`),
    text,
    title: null,
    place: null,
    about: [],
    project: APP,
    quote: null,
    source: null,
    agent: "claude",
    computer: PRO.id,
    made: now - days * DAY,
    confirmed: true,
    accepted: false,
    hidden: false,
    used: null,
    replaces: [],
    ...more,
  });
  const talk = (name, lines, more) => {
    const id = idOf(`odd talk ${name}`);
    const started = more.started ?? now - DAY;
    return {
      id,
      agent: "claude",
      native: id.slice(0, 12),
      project: APP,
      title: name,
      started,
      last: started + lines.length * MINUTE$1,
      messages: lines.length,
      computer: PRO.id,
      hidden: false,
      ...more,
      talk: lines.map(([who, text], i) => {
        return {
          id: idOf(`${id} ${i}`),
          session: id,
          who,
          said: started + i * MINUTE$1,
          text,
          hidden: false,
        };
      }),
    };
  };
  const placed = (place, title, text, days, about = []) =>
    notes.push(
      note(text, days, {
        place: place.split("/"),
        title,
        about,
        project: null,
      }),
    );
  for (let i = 1; i <= 60; i++) {
    const [port, story] = [PORTS[i % PORTS.length], STORIES[i % STORIES.length]];
    placed(
      "Projects/Harbour guide",
      `${port}: ${story}`,
      `In ${port}, ${story} (page ${i}).`,
      i * 3,
    );
  }
  placed("Projects/One thing", "The only one here", "This topic holds one memory.", 8);
  const long = "Nothing here may ever be shortened before the reader has seen";
  placed(
    "Projects/The very long name of a topic of forty a",
    long.slice(0, 60),
    `${long} all of it.`,
    11,
  );
  placed(
    "Boat club",
    "Meets on the first Thursday",
    "The boat club meets on the first Thursday.",
    20,
  );
  placed("Boat club/Winter", "The crane comes in October", "Boats are lifted out in October.", 22, [
    "Boat",
  ]);
  placed("Choir", "Rehearsals are on Wednesdays", "The choir sings on Wednesdays at seven.", 25);
  placed("Taste/旅行", "窓側の席を選ぶ", "列車ではいつも窓側の席を選びます。", 31);
  placed("Taste/旅行", "旅館は朝食つきで予約する", "旅館は朝食つきで予約します。", 33);
  placed("People/العائلة", "تحب القهوة بدون سكر", "العمة سلمى تحب القهوة بدون سكر.", 35);
  placed("People/משפחה", "יום ההולדת של דוד ב־5 במאי", "יום ההולדת של דוד הוא ב־5 במאי.", 36);
  placed("Me/Språk", "Läser svenska och ελληνικά", "Mara reads Swedish and a little Greek.", 40);
  notes.push(
    note("Scratch files are thrown away on Fridays.", 1, { project: NO_PROJECT }),
    note("The printer in the hall needs the long cable.", 3, {
      project: NO_PROJECT,
      confirmed: false,
    }),
  );
  sessions.push(
    talk(
      "What does the printer in the hall need?",
      [["person", "What does the printer in the hall need?"]],
      { project: NO_PROJECT },
    ),
  );
  const first = note("Runs `just release` before **tagging** a build.", 60);
  const approved = note("Runs `just release`, and checks the build before **tagging**.", 30, {
    replaces: [first.id],
  });
  const wanted = note("Tags a build first, and runs `just release` after it.", 2, {
    confirmed: false,
    replaces: [approved.id],
  });
  const drawn = note("The compass is drawn with the needle to the north.", 90);
  const compass = {
    title: "The compass",
    place: ["Projects", "Tidemark", "Charts"],
  };
  const sides = ["The compass turns with the boat.", "The compass stays, and the boat turns."].map(
    (text, i) =>
      note(text, 9 - i, {
        ...compass,
        replaces: [drawn.id],
        agent: i ? "claude" : null,
      }),
  );
  notes.push(first, approved, wanted, drawn, ...sides);
  notes.push(note([...LONG].slice(0, 1e3).join("").trim(), 12));
  notes.push(note("- Skip `just release` on **hotfixes**\n- Tell Jonas", 14, { about: ["Jonas"] }));
  notes.push(note("The old chart viewer needs Java 8.", 200, { computer: THINKPAD.id }));
  notes.push(
    note("The old chart viewer writes its log to the desktop.", 210, { computer: NAMELESS }),
  );
  sessions.push(
    talk(
      "Check the deployment pipeline",
      [
        ["program", "Automated check: verify the deployment pipeline of the harbour page."],
        ["agent", "All four stages passed."],
      ],
      { started: now - 180 * MINUTE$1 },
    ),
    talk(
      "",
      [
        ["person", "The code of the boat house is 4711."],
        ["agent", "I keep that to myself."],
      ],
      { started: now - 300 * MINUTE$1 },
    ),
    talk("", [], { started: now - 360 * MINUTE$1 }),
    talk(`${FIRST_LINE.slice(0, FIRST_LINE.lastIndexOf(" ", 80))}…`, [["person", FIRST_LINE]], {
      started: now - 420 * MINUTE$1,
    }),
    talk("Name the tide stations", [["person", "Name the tide stations by their harbour."]], {
      agent: "pi",
      computer: AIR.id,
      started: now - 2 * DAY,
    }),
    talk("Read the old charts", [["person", "Read the old charts from the disk."]], {
      computer: THINKPAD.id,
      started: now - 190 * DAY,
    }),
  );
  const secret = sessions.find(({ title, messages }) => title === "" && messages > 0);
  secret.talk[0].hidden = true;
  sessions.sort((a, b) => b.started - a.started);
}
const MINUTE = 6e4;
const MODEL_BYTES = 325044860;
/** The program takes nothing longer. */
const LONGEST = 1e3;
const TITLE = 60;
const NAME = 40;
const DAMAGE = {
  text: "The file with your memory is damaged.",
  help: "`vixi-memory repair` saves what can still be read, and keeps a copy of the damaged file.",
};
var Refusal = class extends Error {
  status;
  help;
  needs;
  /** What it was about, as it is by now. */
  now;
  constructor(message, help = null, status = 400, needs = null, now = {}) {
    super(message);
    this.help = help;
    this.status = status;
    this.needs = needs;
    this.now = now;
  }
};
const CHANGED = "Something in it changed since you read it, so nothing was done";
const changedSince = (now, text = CHANGED) => new Refusal(text, null, 409, "reading", now);
/** A note as `vixi-memory import` leaves it: it waits, whoever wrote it. */
function bringIn(note) {
  Object.assign(note, {
    agent: "import",
    quote: null,
    source: null,
    confirmed: false,
    accepted: false,
    used: null,
  });
}
const NO_PAIRING = {
  stage: "none",
  role: "",
  code: null,
  numbers: null,
  other: null,
  replaces: null,
  expires: null,
  error: null,
  stays: [],
};
/** One computer with Vixi Memory on it. Every window that signs in gets its own, so tests never meet. */
var World = class {
  scenario;
  isBroken;
  computer;
  memory;
  plans;
  listeners = /* @__PURE__ */ new Set();
  revision = 1;
  seen;
  agents;
  models;
  sharing;
  pairing = NO_PAIRING;
  partner = null;
  agreed = false;
  activity = [];
  words = WORDS;
  /** Counts the changes of memories. */
  version = 0;
  /** The version of each mark that somebody made. */
  marked = /* @__PURE__ */ new Map();
  constructor(scenario) {
    this.scenario = scenario;
    this.isBroken = scenario === "broken";
    const isNew = scenario === "new";
    this.computer = isNew
      ? MINI
      : ["member", "stranger", "restored-member"].includes(scenario)
        ? AIR
        : PRO;
    const number = scenario === "huge" ? 5e3 : Number(scenario);
    this.memory =
      isNew || scenario === "empty" || scenario === "alone"
        ? {
            sessions: [],
            notes: [],
          }
        : Number.isNaN(number)
          ? madeUpMemory()
          : memoryOf(number);
    if (scenario === "brought") this.memory.notes.forEach(bringIn);
    if (scenario === "odd") addOdd(this.memory, now());
    const world = this;
    this.plans = new Plans({
      live: () => this.live(),
      get stored() {
        return world.memory.notes;
      },
      set stored(notes) {
        world.memory.notes = notes;
      },
    });
    const connected = !["fresh", "new", "empty", "alone"].includes(scenario);
    this.seen = scenario === "fresh" ? 0 : this.memory.sessions.length;
    this.agents = makeAgents(connected, scenario === "empty");
    if (scenario === "alone") for (const agent of this.agents) agent.installed = false;
    if (scenario === "demo") this.plans.addOld();
    this.models = {
      state: "ready",
      done: MODEL_BYTES,
      total: MODEL_BYTES,
      waiting: 0,
      error: null,
      next: null,
    };
    if (!connected) this.changeModels(true);
    if (scenario === "trouble") {
      const error = {
        text: "The search models did not arrive.",
        help: "Check that this computer is online, and that there are 400 MB free.",
      };
      this.models = {
        ...this.models,
        state: "missing",
        done: 0,
        error,
        next: now() + 5 * MINUTE,
      };
    }
    this.sharing =
      !connected || scenario === "pair" ? notShared() : sharedWithAir(scenario === "trouble");
    if (scenario === "member")
      this.sharing = takenOver(this.sharing, {
        name: MINI.name,
        known: true,
      });
    if (scenario === "stranger")
      this.sharing = takenOver(this.sharing, {
        name: STRANGER.name,
        known: false,
      });
    if (scenario === "fresh") this.readSessions();
    if (scenario === "stopped") {
      this.settings.floating = null;
      this.sharing = {
        ...this.sharing,
        ...STOPPED,
      };
    }
    if (scenario.startsWith("restored")) this.sharing = restored(scenario === "restored");
    if (scenario === "troubles")
      this.sharing = {
        ...this.sharing,
        ...manyTroubles(),
      };
    if (scenario === "odd") {
      this.models = {
        ...this.models,
        waiting: 1240,
      };
      this.settings = {
        ...this.settings,
        floating: true,
        autoApprove: true,
        floatingAfter: now() + 38 * MINUTE,
      };
      this.sharing = {
        ...this.sharing,
        removed: [THINKPAD],
        recoverySaved: true,
      };
    }
  }
  listen(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  tell(...topics) {
    if (topics.includes("memory")) this.revision++;
    for (const topic of topics) for (const listener of this.listeners) listener(topic);
  }
  later(ms, work) {
    setTimeout(work, ms);
  }
  /** The sessions come in newest first, a few at a time, as they do when a log is read. */
  readSessions() {
    this.memory.sessions.sort((a, b) => b.started - a.started);
    this.later(400, () => {
      this.seen = Math.min(this.memory.sessions.length, this.seen + 9);
      this.tell("memory");
      if (this.seen < this.memory.sessions.length) this.readSessions();
    });
  }
  handle(method, path, query, body) {
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
    const at = `${method} ${parts[0]}`;
    if (this.isBroken && at === "GET sessions" && parts[1] === this.memory.sessions[0].id)
      throw new Refusal(DAMAGE.text, DAMAGE.help, 500);
    if (parts[0] === "sharing") return this.share(method, parts.slice(1), query, body);
    if (at === "GET state") return this.state();
    const isForAll = ["state", "map", "notes", "search", "around"].includes(parts[0]);
    if (method === "GET" && query.get("viewer") === "agent" && !isForAll)
      throw new Refusal(`There is nothing at ${path}`, null, 404);
    if (at === "GET map") return { notes: this.live() };
    if (at === "GET chats") return { projects: this.projects() };
    if (at === "GET notes")
      return parts[1] ? this.noteStory(parts[1], query) : this.notePage(query);
    if (at === "GET sessions")
      return parts[1] ? this.conversation(parts[1], query) : this.sessionPage(query);
    if (at === "GET messages") return this.messagePage(query);
    if (at === "GET search") return this.search(query);
    if (at === "GET around") return this.around(query);
    if (at === "GET plans" && parts[1]) return this.plan(parts[1]);
    if (at === "POST plans") return this.undoPlan(parts[1], body);
    if (at === "GET checkpoints")
      return parts[1] ? this.wayBack(parts[1]) : { checkpoints: this.plans.checkpoints };
    if (at === "POST checkpoints") {
      const now = this.wayBack(parts[1]);
      if (body.mark !== now.mark) throw changedSince({ checkpoint: now });
      const checkpoint = this.plans.goBack(parts[1], body.without ?? []);
      this.tell("memory");
      return { checkpoint };
    }
    if (at === "POST tool") return this.tool(String(body.name), body.arguments);
    if (at === "POST settings") return this.changeSettings(body);
    if (at === "POST notes") return this.save(body);
    if (at === "PUT notes") return this.change(parts[1], body);
    if (at === "POST places") return this.movePlaces(body);
    if (at === "POST marks") return this.mark(body.marks);
    if (at === "GET erase") return this.toll(String(query.get("id")));
    if (at === "POST repair") return this.repair();
    if (at === "POST erase") return this.erase(String(body.id), yesOrNo(body, "notes"), body.state);
    if (at === "POST agents" && "read" in body)
      return this.readAgent(parts[1], yesOrNo(body, "read"));
    if (at === "POST agents") return this.connect(parts[1], yesOrNo(body, "connected"));
    if (at === "GET activity") return { activity: this.activity };
    if (at === "POST ticket") return { url: "http://127.0.0.1/#ticket=demo" };
    if (at === "POST pretend") return this.pretend(body);
    if (at === "POST models") return this.changeModels(yesOrNo(body, "on"));
    throw new Refusal(`There is nothing at ${path}`, null, 404);
  }
  get sessions() {
    return this.memory.sessions.slice(0, this.seen);
  }
  /** What is counted: neither what is forgotten nor a conversation without a word. */
  talks(sessions = this.sessions) {
    return sessions.filter((session) => session.messages > 0 && !this.isForgotten(session));
  }
  live() {
    return this.notes().filter((note) => !note.hidden && !note.replacedBy);
  }
  /** By itself or with its project. */
  isForgotten({ hidden, project }) {
    return hidden || (project !== null && this.hiddenProjects.has(project));
  }
  state() {
    const [notes, talks] = [this.live(), this.talks()];
    const said = talks.flatMap(({ talk }) => talk);
    return {
      version: "0.2.0",
      computer: this.computer,
      counts: {
        projects: this.projects().filter(({ hidden }) => !hidden).length,
        sessions: talks.length,
        messages: said.filter(({ hidden }) => !hidden).length,
        notes: notes.length,
        memories: notes.length,
        unsorted: notes.filter(({ place }) => place[0] === UNSORTED$1).length,
        review: notes.filter(needsYou).length,
      },
      revision: this.revision,
      forgotten: this.forgotten(),
      indexing: {
        reading: this.seen < this.memory.sessions.length,
        done: this.seen,
        total: this.memory.sessions.length,
      },
      models: this.models,
      damage: this.isBroken ? DAMAGE : null,
      agents: this.agents.map((agent) => ({
        ...agent,
        sessions: talks.filter((session) => session.agent === agent.id).length,
      })),
      sharing: this.sharing,
      pairing: this.pairing.stage,
      settings: { ...this.settings },
      folder: "~/.vixi/memory",
      bytes: 24e3 + this.sessions.length * 296e3,
    };
  }
  /** Whether there is anything to bring back, by itself or with its project. */
  forgotten() {
    const isAny = (all) => all.some((one) => this.isForgotten(one));
    return {
      notes: isAny(this.memory.notes),
      sessions: isAny(this.sessions),
      messages: this.forgottenMessages().length > 0,
    };
  }
  /** Which of these a list of forgotten ones has: of a forgotten project what comes back with it, and else what was
   * forgotten by itself. */
  forgottenOf(all, project) {
    const isAway = project !== null && this.hiddenProjects.has(project);
    return all.filter(
      (one) => one.hidden !== isAway && (project === null || one.project === project),
    );
  }
  forgottenMessages() {
    return this.sessions
      .filter((session) => !this.isForgotten(session))
      .flatMap((session) =>
        session.talk.map((message) => ({
          message,
          session: plain(session),
        })),
      )
      .filter(({ message }) => message.hidden)
      .sort((a, b) => b.message.said - a.message.said);
  }
  settings = {
    cards: true,
    floating: false,
    floatingAfter: 0,
    floatingInPictures: true,
    autoApprove: false,
    window: {},
  };
  /** Only what the small window showed can be approved by itself. */
  changeSettings(body) {
    for (const name of ["cards", "floating", "floatingInPictures", "autoApprove"])
      if (name in body) this.settings[name] = yesOrNo(body, name);
    if (body.autoApprove) this.settings.floating = true;
    if (body.floating === false) this.settings.autoApprove = false;
    if (body.floating) this.settings.floatingAfter = 0;
    if ("floatingAfter" in body) this.settings.floatingAfter = Number(body.floatingAfter);
    if (body.window) {
      if (JSON.stringify(body.window).length > 4096)
        throw new Refusal("window must be an object of at most 4 KB");
      this.settings.window = body.window;
    }
    this.tell("settings");
    return this.settings;
  }
  hiddenProjects = /* @__PURE__ */ new Set();
  names() {
    const all = [...this.sessions, ...this.memory.notes].flatMap(({ project }) => project ?? []);
    return [...new Set(all)];
  }
  projects() {
    const alone = new Set(this.memory.notes.flatMap((note) => (note.hidden ? note.id : [])));
    return this.names()
      .map((name) => {
        const sessions = this.sessions.filter(
          ({ project, hidden, messages }) => project === name && !hidden && messages > 0,
        );
        const isListed = ({ id, project, replacedBy }) =>
          project === name && !replacedBy && !alone.has(id);
        return {
          id: projectId(name),
          name,
          sessions: sessions.length,
          messages: sessions.reduce((sum, session) => sum + session.messages, 0),
          notes: this.notes().filter(isListed).length,
          last: Math.max(0, ...sessions.map((session) => session.last)),
          hidden: this.hiddenProjects.has(name),
        };
      })
      .filter(({ hidden, sessions, notes }) => hidden || sessions + notes > 0);
  }
  notes() {
    const all = this.seen < this.memory.sessions.length ? [] : this.memory.notes;
    const byId = new Map(all.map((note) => [note.id, note]));
    const newer = /* @__PURE__ */ new Map();
    for (const note of all.toSorted((a, b) => b.made - a.made))
      for (const old of note.replaces) newer.set(old, [...(newer.get(old) ?? []), note]);
    const newerThan = ({ id }) => newer.get(id) ?? [];
    /** What was approved gives way only to what was approved too. A forgotten one passes its place on. */
    const successor = (note) => {
      const line = new Set(newerThan(note));
      for (const next of line) {
        const isWithIt = !next.hidden && next.project === note.project;
        if ((!this.isForgotten(next) || isWithIt) && (!note.confirmed || next.confirmed))
          return next;
        newerThan(next).forEach((one) => line.add(one));
      }
    };
    const lastOf = (note) => {
      const next = successor(note);
      return next && (lastOf(next) ?? next);
    };
    /** All that claim the same place, and that nothing replaced since. */
    const rivals = (note) => {
      const family = /* @__PURE__ */ new Set([note]);
      for (const one of family) {
        for (const old of one.replaces) if (byId.has(old)) family.add(byId.get(old));
        newerThan(one).forEach((next) => family.add(next));
      }
      return [...family].filter((one) => one !== note && !this.isForgotten(one) && !successor(one));
    };
    const project = titles(this.names().map((name) => ({ name })));
    const guessed = (name) =>
      name === null || name === "no project" ? [UNSORTED$1] : ["Projects", project(name)];
    return all.map((note) => {
      const hidden = this.isForgotten(note);
      const replacedBy = lastOf(note)?.id ?? null;
      const conflictsWith = hidden || replacedBy ? [] : rivals(note).map(({ id }) => id);
      return {
        ...note,
        title: note.title ?? short(unmarked(note.text), 59),
        place: note.place ?? guessed(note.project),
        placed: note.place !== null,
        was: note.was ?? null,
        changed: note.changed ?? "0",
        strength: strengthOf(note),
        replaces: note.replaces.flatMap((id) => {
          const old = byId.get(id);
          return old && !conflictsWith.includes(id)
            ? {
                id,
                text: old.text,
                made: old.made,
              }
            : [];
        }),
        replacedBy,
        hidden,
        conflictsWith,
        heard: !note.confirmed && note.place?.[1] === "Must know" ? note.quote : null,
        accepted: note.accepted && !note.confirmed && !conflictsWith.length,
      };
    });
  }
  findNote(id) {
    const note = this.notes().find((one) => one.id === id);
    if (!note) throw new Refusal("This memory no longer exists", null, 404);
    return note;
  }
  named(id) {
    const { title, place } = this.findNote(id);
    return {
      id,
      title,
      place,
    };
  }
  noteStory(id, query) {
    const note = this.findNote(id);
    if (!maySee(query)(note)) throw new Refusal("This memory no longer exists", null, 404);
    const replaced = (one) => this.memory.notes.find(({ id }) => id === one.id).replaces;
    const line = /* @__PURE__ */ new Set([note]);
    for (const one of line)
      for (const id of replaced(one))
        if (![...line].some((old) => old.id === id)) line.add(this.findNote(id));
    const past = [...line].filter((old) => old !== note && (old.hidden || old.replacedBy));
    const until = (old) => {
      const after = /* @__PURE__ */ new Set([old]);
      for (const one of after)
        for (const newer of line) if (replaced(newer).includes(one.id)) after.add(newer);
      after.delete(old);
      const able = [...after].filter(({ confirmed }) => confirmed || !old.confirmed);
      return Math.min(...(able.length ? able : [...after]).map(({ made }) => made));
    };
    const history = past
      .filter(maySee(query))
      .sort((a, b) => b.made - a.made)
      .map((old) => ({
        note: old,
        until: until(old),
      }));
    const source = this.messages().find((one) => one.id === note.source && !one.hidden);
    const message = source
      ? {
          text: note.quote ?? source.text,
          said: source.said,
        }
      : null;
    return {
      note,
      newer: note.replacedBy ? this.findNote(note.replacedBy) : null,
      history,
      message,
    };
  }
  around(query) {
    const ids = (query.get("ids") ?? "").split(",").filter((id) => id.length >= 8);
    const isAsked = ({ id }) => ids.some((one) => id.startsWith(one));
    const order = ({ id }) => ids.findIndex((one) => id.startsWith(one));
    const notes = this.notes()
      .filter((note) => isAsked(note) && maySee(query)(note))
      .sort((a, b) => order(a) - order(b))
      .map((note) => ({
        note,
        newer: note.replacedBy ? this.findNote(note.replacedBy) : null,
      }));
    const lit = notes.map(({ note, newer }) => newer ?? note);
    const isUnder = ({ place }, topic) => topic.every((name, i) => place[i] === name);
    const others = this.live()
      .filter((note) => !lit.some(({ id }) => id === note.id))
      .sort((a, b) => b.strength - a.strength);
    const at = lit[0]?.place ?? [];
    const here = at.length ? others.filter((note) => isUnder(note, at)) : [];
    const wider = at.length > 1 ? others.filter((note) => isUnder(note, at.slice(0, -1))) : [];
    const near = here.length < 3 ? [.../* @__PURE__ */ new Set([...here, ...wider])] : here;
    return {
      notes,
      near: near.slice(0, Number(query.get("near") ?? 12)),
      others: near.length,
      mayChange: query.get("viewer") !== "agent",
    };
  }
  messages() {
    return this.sessions.flatMap((session) => session.talk);
  }
  plan(id) {
    const plan = this.plans.one(id);
    if (!plan) throw new Refusal("This plan no longer exists", null, 404);
    return plan;
  }
  undoPlan(id, { mark, groups }) {
    const plan = this.plan(id);
    if (plan.state === "undone" || mark !== plan.mark) throw changedSince({ plan });
    this.plans.undo(id, groups);
    this.tell("memory", "activity");
    return this.plan(id);
  }
  /** What a card shows, and only that, may be taken back with its key: a plan, or a memory that was saved. */
  card(id, method, path, query, body) {
    if (path !== "this" && path !== "undo") {
      if (method !== "GET") throw new Refusal(`There is nothing at ${path}`, null, 404);
      return this.handle(
        method,
        path,
        { get: (name) => (name === "viewer" ? "agent" : query.get(name)) },
        {},
      );
    }
    if (this.plans.one(id)) return path === "undo" ? this.undoPlan(id, body) : this.plan(id);
    const note = this.findNote(id);
    const isAsSaved = !note.replacedBy && !note.confirmed && note.changed === "0";
    const state = note.hidden ? "undone" : isAsSaved ? "done" : "changed";
    if (path === "this" || state === "undone")
      return {
        state,
        note,
      };
    if (state === "changed") throw changedSince({});
    this.mark([
      {
        id,
        field: "hidden",
        on: true,
      },
    ]);
    return this.card(id, method, "this", query, body);
  }
  wayBack(id) {
    const way = this.plans.wayBack(id);
    if (!way) throw new Refusal(`There is no checkpoint ${id} any more`, null, 404);
    return way;
  }
  /** What the program answers an agent, with what it adds for the card. */
  tool(name, asks) {
    const did = {
      id: randomBytes(13).toString("hex"),
      at: now(),
      tool: name,
      agent: "claude",
      notes: [],
    };
    const answer = (text) => ({
      content: [
        {
          type: "text",
          text,
        },
      ],
      isError: false,
      _meta: { "vixi-memory/activity": { ...did } },
    });
    const said = (note) => `[${note.id.slice(0, 8)}] in ${note.place.join(" › ")}`;
    const changed = (plan) => {
      did.plan = plan;
      this.activity.unshift(did);
      this.tell("memory", "activity");
      return answer("Done. The user can undo it.");
    };
    if (name === "rearrange") {
      const { size, ...given } = asks;
      return changed(this.plans.make(size ? askedOf(this.live(), size) : given));
    }
    if (name === "recall") {
      const { hits } = this.search({ get: (key) => (key === "q" ? String(asks.query) : null) });
      const best = hits.filter((hit) => hit.marks.length > 1).slice(0, 4);
      did.notes = best.map(({ id }) => this.named(id));
      for (const note of this.memory.notes)
        if (best.some(({ id }) => id === note.id))
          note.used = {
            times: (note.used?.times ?? 0) + 1,
            at: did.at,
          };
      if (!best.length && hits.length) {
        did.near = true;
        did.notes = hits.slice(0, 4).map(({ id }) => this.named(id));
      }
      const lines = best.map(({ note }) => {
        const { id, place, title, text } = note;
        return `[${id.slice(0, 8)}] ${place.join(" › ")} · ${title}: ${text}`;
      });
      return answer(lines.length ? lines.join("\n") : "Nothing is saved about this.");
    }
    const place = asks.place ? this.settled(String(asks.place).split("/")) : void 0;
    const old = asks.id ?? asks.replaces;
    if (old) {
      const { text, title, about } = asks;
      const to =
        name === "forget"
          ? []
          : [
              {
                text,
                title,
                about,
                place: place?.join("/"),
              },
            ];
      if (name === "remember" && !text) did.tool = "move";
      did.notes = [this.named(String(old))];
      return changed(
        this.plans.make({
          changes: [
            {
              from: [String(old)],
              to,
            },
          ],
        }),
      );
    }
    if (name === "remember") {
      const known = this.live().find(({ text }) => text === asks.text);
      if (known) {
        did.known = true;
        did.notes = [this.named(known.id)];
        return answer(`Already known: ${said(known)}`);
      }
      const saved = this.save({
        ...asks,
        place,
        project: null,
        agent: "claude",
      });
      did.notes = [this.named(saved.id)];
      return answer(`Saved as ${said(saved)}.`);
    }
    throw new Refusal(`There is no tool ${name}`);
  }
  notePage(query) {
    const project = query.get("project") || null;
    const away = new Set(this.forgottenOf(this.memory.notes, project).map(({ id }) => id));
    const { items, more } = page(
      this.notes()
        .filter((note) => !note.replacedBy)
        .filter((note) => (isHiddenAsked(query) ? away.has(note.id) : !note.hidden))
        .filter((note) => project === null || note.project === project)
        .sort((a, b) => b.made - a.made),
      query,
      (note) => note.made,
    );
    return {
      notes: items,
      more,
    };
  }
  sessionPage(query) {
    const project = query.get("project") || null;
    const { items, more } = page(
      (isHiddenAsked(query)
        ? this.forgottenOf(this.sessions, project)
        : this.sessions.filter(
            (one) => !this.isForgotten(one) && (project === null || one.project === project),
          )
      )
        .filter(({ messages }) => messages > 0)
        .map((session) => ({
          ...session,
          hidden: this.isForgotten(session),
        }))
        .sort((a, b) => b.started - a.started),
      query,
      (session) => session.started,
    );
    return {
      sessions: items.map(plain),
      more,
    };
  }
  /** Those that were forgotten by themselves. */
  messagePage(query) {
    if (!isHiddenAsked(query)) throw new Refusal("Messages are read with their conversation.");
    const project = query.get("project") || null;
    const { items, more } = page(
      this.forgottenMessages().filter(
        ({ session }) => project === null || session.project === project,
      ),
      query,
      ({ message }) => message.said,
    );
    return {
      messages: items,
      more,
    };
  }
  conversation(id, query) {
    const session = this.sessions.find((one) => one.id === id);
    const hidden = session !== void 0 && this.isForgotten(session);
    if (!session || !maySee(query)({ hidden }))
      throw new Refusal("This session no longer exists", null, 404);
    const talk = session.talk
      .map((message) => ({
        ...message,
        hidden: message.hidden || hidden,
      }))
      .filter(maySee(query));
    const limit = Number(query.get("limit") ?? 50);
    const at = talk.findIndex((message) => message.id === query.get("around"));
    const from = Math.max(0, at - Math.floor((limit - 1) / 2));
    return {
      session: {
        ...plain(session),
        hidden,
      },
      messages: talk.slice(from, from + limit),
      before: from > 0,
      after: from + limit < talk.length,
    };
  }
  search(query) {
    const start = performance.now();
    const typing = query.get("typing") === "true";
    const inChats = query.get("chats") === "true";
    if (inChats && query.get("viewer") === "agent")
      throw new Refusal("Only the person can search past chats");
    const words = typing ? wordsOf(query.get("q") ?? "") : alike(wordsOf(query.get("q") ?? ""));
    const hits = [];
    const look = (text, more) => {
      const all = matchWords(text, words);
      const some = all ?? words.flatMap((word) => matchWords(text, [word]) ?? []);
      if (typing ? !all : !some.length) return;
      const from = text.length > 200 ? Math.max(0, Math.min(...some.map(([at]) => at)) - 60) : 0;
      const cut = `${from ? "…" : ""}${text
        .slice(from, from + 200)
        .split("\n")
        .map(unmarked)
        .join("\n")}`;
      const marked = words.flatMap((word) => matchWords(cut, [word]) ?? []);
      const marks = [...new Map(marked.map((mark) => [mark[0], mark])).values()].sort(
        (a, b) => a[0] - b[0],
      );
      const score =
        marks.length * 10 +
        (more.kind === "note" ? 25 : 0) +
        (more.who === "person" ? 4 : 0) +
        more.at / 1e13;
      hits.push({
        ...more,
        text: cut,
        marks,
        score,
      });
    };
    if (words.length && !inChats)
      for (const note of this.live())
        look([note.title, note.text, note.place.join(" › "), ...note.about].join("\n"), {
          kind: "note",
          id: note.id,
          note,
          session: null,
          who: null,
          at: note.made,
          project: note.project,
        });
    if (words.length && inChats) {
      const said = /* @__PURE__ */ new Set();
      for (const session of this.sessions)
        for (const message of session.talk) {
          if (said.has(message.text)) continue;
          said.add(message.text);
          const { id, who, said: at, text } = message;
          look(text, {
            kind: "message",
            id,
            note: null,
            session: plain(session),
            who,
            at,
            project: session.project,
          });
        }
    }
    hits.sort((a, b) => b.score - a.score);
    const best = hits.slice(0, typing ? 30 : 12).map(({ score: _, ...hit }) => hit);
    const nothing = best.length === 0;
    return {
      hits: best,
      nothing,
      weak: !nothing && !best.some((hit) => matchWords(hit.text, wordsOf(query.get("q") ?? ""))),
      ms: Math.round(performance.now() - start),
    };
  }
  /** Only for tests: an agent did this. With `text` it saves a note first. */
  pretend({ text, title = null, place = null, replaces = [], notes = [], ...did }) {
    const id = randomBytes(13).toString("hex");
    if (text)
      this.memory.notes.push({
        about: [],
        quote: null,
        source: null,
        confirmed: false,
        accepted: false,
        hidden: false,
        used: null,
        id,
        text: String(text),
        title,
        place,
        project: null,
        agent: "claude",
        computer: this.computer.id,
        made: now(),
        replaces,
      });
    this.activity.unshift({
      agent: "claude",
      notes: (text ? [id] : notes).map((one) => this.named(one)),
      tool: text ? "remember" : "recall",
      at: now(),
      ...did,
      id: randomBytes(13).toString("hex"),
    });
    this.tell("activity", ...(text ? ["memory"] : []));
    return { id };
  }
  save(body) {
    const text = String(body.text ?? "").trim();
    if (!text) throw new Refusal("Write a sentence first");
    if ([...text].length > LONGEST) throw new Refusal(`A memory has at most ${LONGEST} characters`);
    const old = body.replaces
      ? this.memory.notes.find((note) => note.id === body.replaces)
      : void 0;
    const note = {
      id: body.agent ? idOf(`${body.project} ${text}`) : randomBytes(13).toString("hex"),
      text,
      title: body.title ? titleOf(String(body.title)) : (old?.title ?? null),
      place: body.place ? this.settled(body.place) : (old?.place ?? null),
      about: body.about ?? old?.about ?? [],
      project: body.project ?? null,
      quote: body.quote ? String(body.quote) : (old?.quote ?? null),
      source: old?.source ?? null,
      agent: body.agent ? String(body.agent) : null,
      computer: this.computer.id,
      made: now(),
      confirmed: !body.agent,
      accepted: false,
      hidden: false,
      used: null,
      replaces: old ? [old.id] : [],
    };
    this.memory.notes.push(note);
    this.tell("memory");
    return this.findNote(note.id);
  }
  stored(id) {
    const note = this.memory.notes.find((one) => one.id === id);
    if (!note) throw new Refusal("This memory no longer exists", null, 404);
    return note;
  }
  nextVersion() {
    return String(++this.version);
  }
  /** How a memory is, to go back to after it was `changed`. */
  before({ id, title, place, about, was }, changed) {
    return {
      id,
      title: title ?? "",
      place: place ?? [],
      about,
      was: was ?? [],
      changed,
    };
  }
  /** Changes what the person says, and so approves it. Another sentence is another memory in its place. */
  change(id, { text, title, place, about, changed }) {
    const note = this.stored(id);
    if (changed !== void 0 && (changed !== (note.changed ?? "0") || this.findNote(id).replacedBy))
      throw new Refusal(
        "This memory was changed since you read it, so nothing was saved",
        null,
        409,
        "reading",
      );
    const next = {
      title: title === void 0 ? note.title : title ? titleOf(String(title)) : null,
      place: place === void 0 ? note.place : this.settled(place),
      about: about === void 0 ? note.about : about,
    };
    if (text !== void 0 && String(text).trim() !== note.text) {
      const saved = this.save({
        ...next,
        text,
        project: note.project,
        replaces: id,
      });
      const before = this.before(this.stored(saved.id), saved.changed);
      return {
        ...saved,
        before: [
          {
            ...before,
            marks: [[saved.id, "hidden", true, null]],
          },
        ],
      };
    }
    const before = this.before(note, this.nextVersion());
    const back = note.confirmed
      ? []
      : [
          {
            id,
            field: "confirmed",
            on: false,
          },
        ];
    Object.assign(note, next, { changed: before.changed });
    const { hid } = this.mark([
      {
        id,
        field: "confirmed",
        on: true,
      },
    ]);
    back.push(
      ...hid.map((id) => ({
        id,
        field: "hidden",
        on: false,
      })),
    );
    const marks = back.map(({ id, field, on }) => [
      id,
      field,
      on,
      this.marked.get(`${id} ${field}`) ?? null,
    ]);
    return {
      ...this.findNote(id),
      before: [
        {
          ...before,
          marks,
        },
      ],
    };
  }
  /** One to three names, each spelled as it is there already. */
  settled(names) {
    const place = names.map((name) => name.trim());
    if (!place.length || place.length > 3 || place.some((name) => !name))
      throw new Refusal("A place has one to three names");
    if (place.some((name) => [...name].length > NAME))
      throw new Refusal(`A name has at most ${NAME} characters`);
    const all = [
      ...SECTIONS.map((name) => [name]),
      [UNSORTED$1],
      ...this.notes().map((note) => note.place),
    ];
    const settled = [];
    for (const [i, name] of place.entries()) {
      const there = all.find(
        (one) =>
          settled.every((name, i) => one[i] === name) &&
          one[i]?.toLowerCase() === name.toLowerCase(),
      );
      settled.push(there?.[i] ?? name);
    }
    return settled;
  }
  /** A topic goes somewhere else with all in it, one memory does, or each of these is again as it was. */
  movePlaces({ from, to, notes }) {
    const goes = /* @__PURE__ */ new Map();
    const list = notes ?? [];
    for (const one of list) {
      if (one.changed === void 0) {
        goes.set(this.stored(one.id).id, { place: this.settled(one.place) });
        continue;
      }
      const { id, changed, title, place, about, was, marks = [] } = one;
      const note = this.memory.notes.find((other) => other.id === id);
      if (!note || (note.changed ?? "0") !== changed) continue;
      for (const [id, field, on, version] of marks)
        if ((this.marked.get(`${id} ${field}`) ?? null) === version) this.markOne(id, field, on);
      goes.set(id, {
        title: title || null,
        place: place.length ? place : null,
        about,
        was: was.length ? was : void 0,
      });
    }
    const left = list.length - goes.size;
    if (!notes) {
      const old = from.map((name) => name.toLowerCase());
      const next = this.settled(to);
      for (const { id, place } of this.notes()) {
        if (!old.every((name, i) => place[i]?.toLowerCase() === name)) continue;
        const names = [...next, ...place.slice(old.length)];
        if (names.length > 3)
          throw new Refusal("A place has at most three names", "Choose one further up.");
        goes.set(id, { place: names });
      }
    }
    const before = [...goes].map(([id, next]) => {
      const note = this.stored(id);
      const before = this.before(note, this.nextVersion());
      Object.assign(note, next, { changed: before.changed });
      return before;
    });
    this.tell("memory");
    return {
      moved: this.live().filter(({ id }) => goes.has(id)).length,
      left,
      before,
    };
  }
  /** All of them or none. */
  mark(marks) {
    if (!Array.isArray(marks)) throw new Refusal("Which marks?");
    const all = [...this.projects(), ...this.memory.notes, ...this.sessions, ...this.messages()];
    const known = new Set(all.map((one) => one.id));
    for (const { id, on } of marks) {
      if (typeof on !== "boolean") throw new Refusal("on must be true or false");
      if (!known.has(id)) throw new Refusal(`There is nothing with the id ${id}`, null, 404);
    }
    const isNote = ({ id }) => this.memory.notes.some((note) => note.id === id);
    const right = marks
      .filter((one) => one.field === "confirmed" && one.on && isNote(one))
      .map(({ id }) => id);
    const isSo = ({ id, field }) => {
      if (field === "hidden" && this.projects().some((one) => one.id === id && one.hidden))
        return true;
      const note = this.memory.notes.find((one) => one.id === id);
      const other = [...this.sessions, ...this.messages()].find((one) => one.id === id);
      return note ? note[field] : field === "hidden" && other?.hidden === true;
    };
    const changed = marks
      .filter((one) => isSo(one) !== one.on)
      .map(({ id, field, on }) => ({
        id,
        field,
        on,
      }));
    const going = marks
      .filter((one) => one.field === "hidden" && one.on && isNote(one))
      .map(({ id }) => id);
    const hid = this.forgetRivals(right, going);
    for (const { id, field, on } of marks) this.markOne(id, field, on);
    this.tell("memory");
    return {
      hid,
      changed,
    };
  }
  markOne(id, field, on) {
    this.marked.set(`${id} ${field}`, this.nextVersion());
    const project = this.projects().find((one) => one.id === id);
    if (project && on) this.hiddenProjects.add(project.name);
    if (project && !on) this.hiddenProjects.delete(project.name);
    const note = this.memory.notes.find((one) => one.id === id);
    if (note) note[field] = on;
    const other = [...this.sessions, ...this.messages()].find((one) => one.id === id);
    if (other) other.hidden = on;
  }
  /** Which of the notes that disagree are right was said. The others go, and with each that goes what it had replaced. */
  forgetRivals(right, going) {
    const line = (id) => [id, ...this.memory.notes.find((note) => note.id === id).replaces];
    const stays = new Set(right.flatMap(line));
    const all = [
      ...right.flatMap((id) => this.findNote(id).conflictsWith).flatMap(line),
      ...going.flatMap((id) => line(id).slice(1)),
    ];
    const losing = new Set(all.filter((id) => !stays.has(id) && !this.stored(id).hidden));
    for (const id of losing) this.markOne(id, "hidden", true);
    return [...losing];
  }
  toll(id) {
    const { sessions, notes, taken } = this.partsOf(id);
    const messages = sessions.reduce((sum, session) => sum + session.messages, 0);
    const old = new Set(this.notes().flatMap((note) => (note.replacedBy ? note.id : [])));
    const again = (gone) => {
      const ids = new Set(gone.map((note) => note.id));
      const left = this.memory.notes.filter((note) => !ids.has(note.id) && !note.hidden);
      const isBack = ({ id }) => old.has(id) && !left.some((note) => note.replaces.includes(id));
      return left.filter(isBack).map(({ text }) => text);
    };
    const say = (note) =>
      note.text +
      (old.has(note.id) ? " (replaced since)" : this.isForgotten(note) ? " (forgotten)" : "");
    const toll = {
      forgotten: sessions.filter((session) => this.isForgotten(session)).length,
      notes: notes.length,
      goes: notes.filter((note) => note.id !== id).map(say),
      taken: taken.map(say),
      alike: [],
      again: again(notes),
      againWithNotes: again([...notes, ...taken]),
    };
    return {
      sessions: sessions.length,
      messages,
      ...toll,
      state: JSON.stringify(toll),
    };
  }
  repair() {
    this.isBroken = false;
    this.tell("memory", "settings");
    const { sessions, notes } = this.memory;
    const messages = sessions.reduce((sum, { messages }) => sum + messages, 0);
    return {
      saved: {
        sessions: sessions.length,
        messages,
        notes: notes.length,
        incomplete: true,
        withoutLogs: false,
      },
    };
  }
  /** What is erased with something, and the notes from elsewhere that came from it. */
  partsOf(id) {
    const project = this.projects().find((one) => one.id === id)?.name;
    const sessions = this.memory.sessions.filter(
      (session) => session.id === id || session.project === project,
    );
    const said = new Set(sessions.flatMap((session) => session.talk.map((message) => message.id)));
    const isPart = (note) => note.id === id || (project !== void 0 && note.project === project);
    return {
      sessions,
      notes: this.memory.notes.filter(isPart),
      taken: this.memory.notes.filter((note) => !isPart(note) && said.has(note.source ?? "")),
    };
  }
  erase(id, withNotes, state) {
    if (state !== void 0 && state !== this.toll(id).state)
      throw new Refusal(
        "What goes changed while you were asked, so nothing was erased. Look again",
      );
    const { sessions, notes, taken } = this.partsOf(id);
    const gone = new Set(withNotes ? [...notes, ...taken] : notes);
    const names = this.names();
    this.memory.notes = this.memory.notes.filter((note) => !gone.has(note));
    const before = this.memory.sessions.length;
    this.memory.sessions = this.memory.sessions.filter((session) => !sessions.includes(session));
    this.seen -= before - this.memory.sessions.length;
    const left = new Set(this.names());
    for (const name of names) if (!left.has(name)) this.hiddenProjects.delete(name);
    this.tell("memory");
    return {};
  }
  agent(id) {
    const agent = this.agents.find((one) => one.id === id);
    if (!agent) throw new Refusal(`There is no agent called ${id}`, null, 404);
    return agent;
  }
  readAgent(id, read) {
    this.agent(id).read = read;
    this.tell("agents");
    return this.state();
  }
  connect(id, connected) {
    this.agent(id).connected = connected;
    this.tell("agents");
    return this.state();
  }
  changeModels(on) {
    this.models = {
      ...this.models,
      state: on ? "downloading" : "off",
      done: 0,
      error: null,
      next: null,
    };
    const step = () => {
      if (this.models.state !== "downloading") return;
      const done = Math.min(MODEL_BYTES, this.models.done + MODEL_BYTES / 12);
      this.models = {
        ...this.models,
        done,
        state: done === MODEL_BYTES ? "ready" : "downloading",
      };
      this.tell("models");
      this.later(400, step);
    };
    if (on) this.later(400, step);
    this.tell("models");
    return {};
  }
  share(method, [what, id], query, body) {
    const at = `${method} ${what ?? ""}`.trim();
    if (at === "GET")
      return {
        sharing: this.sharing,
        offers: this.offers(),
        pairing: this.pairing,
      };
    if (at === "GET pairing") return this.pairing;
    if (at === "POST routes") return this.addRoute(body.kind, body);
    if (at === "DELETE routes") {
      const gone = this.sharing.routes.find((route) => route.id === id);
      if (!gone) throw new Refusal(`There is nothing with the id ${id}`, null, 404);
      if (gone.error && !gone.error.text.endsWith("is full.") && query.get("anyway") !== "true")
        throw unread(gone.label);
      const routes = this.sharing.routes.filter((route) => route !== gone);
      this.changeSharing({
        routes,
        on: routes.length > 0,
      });
      return { stays: STAYS[gone.kind] };
    }
    if (at === "POST now") return this.shareNow();
    if (at === "POST recovery") {
      const { owner, hasWords } = this.sharing;
      if (!owner)
        throw new Refusal(
          "Only the owner can do this.",
          "Open Vixi Memory on the owner's computer.",
        );
      if (!hasWords) throw new Refusal("Sharing stopped.", "Choose where to share.");
      if (id !== "saved") return { words: this.words };
      return this.changeSharing({
        recoverySaved: true,
        wordsWait: false,
      });
    }
    if (at === "DELETE computers") {
      this.changeSharing({
        computers: this.sharing.computers.filter((computer) => computer.id !== id),
      });
      return {
        signOut: query.get("have") === "false" ? this.sharing.routes.map(({ label }) => label) : [],
      };
    }
    if (at === "POST former")
      return this.changeSharing({
        former: this.sharing.former.filter((one) => one.id !== body.id),
      });
    if (at === "POST owner") return this.allowOwner(yesOrNo(body, "accept"));
    if (at === "POST check") return checkWords(String(body.words));
    if (at === "POST invite") return this.invite();
    if (at === "POST join") return this.join(String(body.code), body);
    if (at === "POST recover") return this.recover(String(body.words), body);
    if (at === "POST answer") return this.answer(yesOrNo(body, "same"));
    throw new Refusal(`There is nothing at sharing/${what}`, null, 404);
  }
  changeSharing(change) {
    this.sharing = {
      ...this.sharing,
      ...change,
    };
    this.tell("sharing");
    return {};
  }
  allowOwner(accept) {
    if (!accept)
      return this.changeSharing({
        on: false,
        hasWords: false,
        newOwner: null,
        stopped: "declined",
        problems: [
          "You did not accept the new owner. Sharing stopped. What this computer had is still here. Whoever took over has your recovery words and can read what was shared. Start anew in another place, and add your other computers there.",
        ],
      });
    const next = this.sharing.newOwner?.known ? MINI : STRANGER;
    const others = this.sharing.computers
      .filter((one) => one.id !== next.id)
      .map((one) => ({
        ...one,
        owner: false,
      }));
    const owner = {
      ...next,
      you: false,
      owner: true,
      seen: now(),
    };
    return this.changeSharing({
      newOwner: null,
      computers: [...others, owner],
    });
  }
  addRoute(kind, body) {
    const label = this.check(kind, body);
    if (this.sharing.on && this.sharing.routes.some((route) => route.label === label))
      throw new Refusal(`This is the same place as ${label}.`, "Choose another place.");
    const stays = this.sharing.stopped ? [STAYS[kind] ?? []].flat() : [];
    const you = {
      ...this.computer,
      you: true,
      owner: true,
      seen: now(),
    };
    if (!this.sharing.on)
      this.sharing = {
        ...notShared(),
        on: true,
        owner: true,
        hasWords: true,
        computers: [you],
      };
    this.changeSharing({
      routes: [
        ...this.sharing.routes,
        {
          id: `route-${label}`,
          kind,
          label,
          ok: now(),
          error: null,
          busy: false,
          by: null,
          only: [],
        },
      ],
      known: this.sharing.known.filter((way) => way.kind !== kind),
    });
    return { stays };
  }
  /** Tries a place out, as the program does, and says what it is called. */
  check(kind, { value, s3 }) {
    const bucket = s3;
    if (bucket && !isSafe(bucket.endpoint))
      throw new Refusal(
        "The way to this storage server is not encrypted.",
        "Use an address that begins with https://.",
      );
    if (kind === "folder" && !isWhole(String(value)))
      throw new Refusal(
        `The folder ${value} is not there.`,
        "Connect the disk, or start the program that brings the folder here.",
      );
    if (
      kind === "git" &&
      value &&
      !/^((https|ssh):\/\/[^:/]|[\w.-]{2,}(@[\w.-]+)?:[^:/])/.test(String(value))
    )
      throw new Refusal(
        "This is not the address of a repository.",
        "It begins with https:// or git@.",
      );
    const offer = this.offers().find((one) => one.kind === kind);
    if (bucket) return `${bucket.bucket} at ${bucket.endpoint.replace(/^https?:\/\//, "")}`;
    return (
      offer.choices.find((choice) => choice.value === value)?.label ?? String(value ?? offer.label)
    );
  }
  /** First only looks. With `sure` this computer becomes the owner, and there are new words. */
  recover(words, body) {
    if (
      words !==
      "harbour velvet lantern orbit maple quiet copper island thunder pencil meadow glacier ribbon candle forest anchor pepper window marble falcon garden silver compass winter"
    )
      throw new Refusal(
        "These words open nothing.",
        "They may have been replaced by newer ones. Check the order of all 24 words.",
        400,
        "words",
      );
    const isMember = this.sharing.on;
    const isTwo = this.scenario === "stopped";
    if (!isMember && body.kind !== (isTwo ? "folder" : "git")) {
      this.check(body.kind, body);
      throw new Refusal(
        "These words open nothing there.",
        "Check the words and the place. New words work only where your computers have shared since.",
      );
    }
    const { sessions, notes } = madeUpMemory();
    const before = now() - 4320 * MINUTE;
    const two = isTwo ? twoMemories() : [];
    const computers = isMember
      ? this.sharing.computers
      : two.length
        ? (two.find(({ vault }) => vault === body.vault)?.computers ?? two[0].computers)
        : [PRO, AIR].map((one, i) => ({
            ...one,
            you: false,
            owner: i === 0,
            seen: before,
          }));
    if (body.sure !== true) {
      const lost = {
        vault: "vault",
        computers,
        sessions: sessions.length,
        notes: notes.length,
        missing: [],
      };
      return { found: isTwo ? two : [lost] };
    }
    const kept = computers
      .filter(({ id }) => body.keep.includes(id))
      .map((one) => ({
        ...one,
        you: false,
        owner: false,
        waits: true,
      }));
    const you = {
      ...this.computer,
      you: true,
      owner: true,
      seen: now(),
    };
    if (!isMember) {
      this.memory = madeUpMemory();
      this.seen = sessions.length;
      this.sharing = notShared();
      this.addRoute(body.kind, body);
    }
    this.words = NEW_WORDS;
    this.changeSharing({
      owner: true,
      hasWords: true,
      wordsWait: true,
      newOwner: null,
      computers: [you, ...kept],
    });
    this.tell("memory");
    return {
      words: NEW_WORDS,
      stays: isTwo ? [STAYS.folder] : [],
    };
  }
  offers() {
    if (this.scenario === "stopped") return fewWays(offers());
    return this.scenario === "fresh" || this.scenario === "empty" ? offersOfNothing() : offers();
  }
  shareNow() {
    this.changeSharing({
      routes: this.sharing.routes.map((route) => ({
        ...route,
        busy: true,
      })),
    });
    this.later(900, () =>
      this.changeSharing({
        routes: this.sharing.routes.map((route) => ({
          ...route,
          busy: false,
          ok: now(),
          error: null,
        })),
      }),
    );
    return {};
  }
  pair(change) {
    this.pairing = {
      ...this.pairing,
      ...change,
    };
    this.tell("sharing");
    return this.pairing;
  }
  invite() {
    if (!this.sharing.on) throw new Refusal("Sharing stopped.", "Choose where to share.");
    if (this.sharing.wordsWait)
      throw new Refusal(
        "Write down the new recovery words first. Sharing goes on after that.",
        "They are in the window under Settings, Computers.",
      );
    this.partner = null;
    this.agreed = false;
    const code = `vixi-memory1-${randomBytes(36).toString("base64url")}`;
    invitations.set(code, this);
    if (this.scenario === "pair")
      return this.pair({
        ...NO_PAIRING,
        role: "owner",
        stage: "waiting",
        code,
        expires: soon(),
      });
    this.later(4e3, () => {
      if (this.pairing.code !== code || this.pairing.stage !== "waiting") return;
      const replaces = this.sharing.computers.find(({ id }) => id === MINI.id)?.name ?? null;
      this.pair({
        stage: "compare",
        numbers: threeNumbers(),
        replaces,
      });
    });
    return this.pair({
      ...NO_PAIRING,
      role: "owner",
      stage: "waiting",
      code,
      expires: soon(),
    });
  }
  join(given, { value, s3, anyway }) {
    const code = given.replace(/\s/g, "");
    if (!/^(vixi-memory|nightbook)1-[\w-]{20,}$/.test(code))
      throw new Refusal(
        "This is not a whole code.",
        "Copy it again on the other computer, from the beginning to the end.",
      );
    if (code === CODES.folder && !isWhole(String(value ?? "")))
      throw new Refusal(
        "The shared folder (/Volumes/Shared) has not reached this computer.",
        "Wait until it is there, or write down where it is on this computer.",
        400,
        "folder",
      );
    if (code === CODES.bucket && !s3)
      throw new Refusal(
        "The bucket vixi-memory at https://storage.example needs a key.",
        "Enter a key for it, then try again.",
        400,
        "key",
      );
    if (code === CODES.unread && anyway !== true) throw unread("iCloud Drive");
    const other = invitations.get(code);
    invitations.delete(code);
    if (!other && !Object.values(CODES).includes(code))
      throw new Refusal(
        "This code was used already or is too old.",
        "Get a new one on the other computer.",
      );
    this.partner = other ?? null;
    this.agreed = false;
    this.pair({
      ...NO_PAIRING,
      role: "new",
      stage: "waiting",
    });
    this.later(1200, () => {
      const numbers = threeNumbers();
      this.pair({
        stage: "compare",
        numbers,
        other: other?.computer.name ?? PRO.name,
      });
      if (!other) return;
      other.partner = this;
      const replaces =
        other.sharing.computers.find(({ id }) => id === this.computer.id)?.name ?? null;
      other.pair({
        stage: "compare",
        numbers,
        replaces,
      });
    });
    return this.pairing;
  }
  answer(same) {
    if (!same) {
      if (this.agreed && (this.partner?.agreed ?? true))
        throw this.pairing.role === "owner"
          ? new Refusal(
              "Too late, the other computer is added.",
              "Remove it in the list of computers.",
            )
          : new Refusal("Too late, this computer is added.", "Remove it on the owner's computer.");
      const differ =
        "You said no, so nothing was shared. If the numbers differ, somebody may have changed the code on its way. Make a new code to try again.";
      if (this.pairing.stage === "compare")
        this.pair({
          stage: "failed",
          error: differ,
        });
      else this.giveUp("Stopped here.");
      this.partner?.giveUp("The other computer stopped.");
      return {};
    }
    this.agreed = true;
    this.pair({ stage: "finishing" });
    const { partner } = this;
    if (partner && !partner.agreed) return {};
    for (const world of [this, partner])
      if (world?.pairing.role === "owner")
        world.pair({ other: (world.partner?.computer ?? MINI).name });
    this.later(1100, () => {
      for (const world of [this, partner]) world?.finishPairing();
    });
    return {};
  }
  /** After its yes the new computer does not know whether it is in the list already. */
  giveUp(who) {
    const rest =
      this.pairing.role === "new" && this.agreed
        ? "If the other computer lists this one already, remove it there."
        : "Nothing was shared. Make a new code to try again.";
    this.agreed = false;
    this.pair({
      stage: "failed",
      error: `${who} ${rest}`,
    });
  }
  finishPairing() {
    const other = this.partner;
    const stays =
      this.pairing.role === "new" && this.sharing.on
        ? this.sharing.routes.flatMap(({ kind }) => STAYS[kind] ?? [])
        : [];
    if (this.pairing.role === "new") {
      this.memory = other ? other.memory : madeUpMemory();
      this.seen = this.memory.sessions.length;
      const computers = (other?.sharing.computers ?? sharedWithAir(false).computers).map((one) => ({
        ...one,
        you: false,
      }));
      this.sharing = {
        ...(other?.sharing ?? sharedWithAir(false)),
        owner: false,
        hasWords: false,
        computers: [
          ...computers.filter((one) => one.id !== this.computer.id),
          {
            ...this.computer,
            you: true,
            owner: false,
            seen: now(),
          },
        ],
      };
    } else {
      const joined = {
        ...(other?.computer ?? MINI),
        you: false,
        owner: false,
        seen: now(),
      };
      this.sharing = {
        ...this.sharing,
        computers: [...this.sharing.computers.filter((one) => one.id !== joined.id), joined],
      };
    }
    this.pair({
      stage: "done",
      stays,
    });
    this.tell("memory");
  }
};
const invitations = /* @__PURE__ */ new Map();
/** Asked before a computer leaves a place where something cannot be read. */
const unread = (label) =>
  new Refusal(
    `${label} does not answer. What is new there may be missing here.`,
    "Try again in a while, or go on without them.",
    400,
    "anyway",
  );
/** Accepted without a second window, for tests of the new computer alone. Three of them ask for something first. */
const CODES = {
  plain: `vixi-memory1-${"demo".repeat(8)}`,
  folder: `vixi-memory1-${"folder".repeat(6)}`,
  bucket: `vixi-memory1-${"bucket".repeat(6)}`,
  unread: `vixi-memory1-${"unread".repeat(6)}`,
};
function yesOrNo(body, name) {
  const said = body[name];
  if (typeof said !== "boolean") throw new Refusal(`Say true or false in ${name}`);
  return said;
}
const soon = () => now() + 10 * MINUTE;
function threeNumbers() {
  const number = () => String(1e3 + (randomBytes(2).readUInt16BE() % 8192));
  return [number(), number(), number()];
}
function titleOf(text) {
  const title = text.trim().replace(/\.$/, "");
  if (!title) throw new Refusal("Write a title first");
  if ([...title].length > TITLE) throw new Refusal(`A title has at most ${TITLE} characters`);
  return title;
}
/** What is forgotten only the person still sees. */
const maySee =
  (query) =>
  ({ hidden }) =>
    !(hidden && query.get("viewer") === "agent");
const isHiddenAsked = (query) => query.get("hidden") === "true";
const isWhole = (folder) => /^(~\/|\/)/.test(folder);
/** On this computer or at home nobody listens. */
const isSafe = (address) =>
  !address.includes("://") ||
  address.startsWith("https://") ||
  /^http:\/\/(localhost|127\.|10\.|192\.168\.|[\w-]+\.local)/.test(address);
/** A line as search shows it, without the signs of Markdown. */
const unmarked = (line) =>
  line
    .replace(/^[# ]+/, "")
    .replace(/^[-*] /, "")
    .replace(/\*\*|`/g, "");
function plain({ talk: _, ...session }) {
  return session;
}
function page(items, query, time) {
  const before = Number(query.get("before") ?? 1e400);
  const limit = Number(query.get("limit") ?? 50);
  const rest = items.filter((item) => time(item) < before);
  const last = rest[limit - 1];
  const end = last ? rest.findLastIndex((item) => time(item) === time(last)) + 1 : rest.length;
  return {
    items: rest.slice(0, end),
    more: rest.length > end,
  };
}
function makeAgents(connected, bare) {
  const unread = ["claude-desktop", "cursor"];
  const agent = (id, name, installed, note = null) => ({
    id,
    name,
    installed,
    connected: connected && installed && !unread.includes(id),
    sessions: 0,
    note,
    read: unread.includes(id) ? null : true,
  });
  return [
    agent("claude", "Claude Code", true),
    agent(
      "claude-desktop",
      "Claude Desktop",
      !bare,
      "It can use the memory. Its own chats are not read.",
    ),
    agent("codex", "Codex", !bare, "Also in the ChatGPT desktop app."),
    agent(
      "antigravity",
      "Antigravity",
      !bare,
      "This is for Antigravity by itself. In T3 Code, add Vixi Memory under Settings, Tools.",
    ),
    agent("opencode", "OpenCode", !bare),
    agent("cursor", "Cursor", !bare, "It can use the memory. Its own chats are not read."),
    agent("gemini", "Gemini CLI", false),
    agent("pi", "Pi", false),
  ];
}
function notShared() {
  return {
    on: false,
    owner: false,
    computers: [],
    routes: [],
    hasWords: false,
    recoverySaved: false,
    problems: [],
    known: [],
    former: [],
    removed: [],
    newOwner: null,
    wordsWait: false,
    stopped: null,
  };
}
function sharedWithAir(trouble) {
  const git = {
    id: "route-git",
    kind: "git",
    label: "GitHub",
    ok: now() - 3 * MINUTE,
    error: null,
    busy: false,
    by: null,
    only: [],
  };
  const folder = {
    ...git,
    id: "route-folder",
    kind: "folder",
    label: "iCloud Drive",
    ok: now() - 1560 * MINUTE,
    by: AIR.name,
    only: [],
  };
  return {
    ...notShared(),
    on: true,
    owner: true,
    computers: [
      {
        ...PRO,
        you: true,
        owner: true,
        seen: now(),
      },
      {
        ...AIR,
        you: false,
        owner: false,
        seen: now() - 41 * MINUTE,
      },
    ],
    known: trouble ? [THEIR_BUCKET] : [],
    former: trouble ? [LEFT_BEHIND] : [],
    routes: trouble
      ? [
          git,
          {
            ...folder,
            error: {
              text: "iCloud Drive is full.",
              help: "Make some room, or stop using it. GitHub still works.",
              needs: null,
            },
          },
        ]
      : [git],
    hasWords: true,
    recoverySaved: false,
    problems: trouble
      ? [
          "MacBook Air may still have what you erased last. It is erased there too as soon as MacBook Air shares here again.",
        ]
      : [],
  };
}
/** This computer is one of three, and does not go by the new owner before the person says yes. */
function takenOver(sharing, newOwner) {
  const others = [PRO, MINI].map((one) => ({
    ...one,
    you: false,
    owner: one === PRO,
    seen: now() - 12 * MINUTE,
  }));
  return {
    ...sharing,
    owner: false,
    hasWords: false,
    computers: [
      {
        ...AIR,
        you: true,
        owner: false,
        seen: now(),
      },
      ...others,
    ],
    newOwner,
  };
}
const THEIR_BUCKET = {
  kind: "s3",
  label: "vixi-memory at storage.example",
  computer: AIR.name,
  endpoint: "https://storage.example",
  region: "auto",
  bucket: "vixi-memory",
};
const LEFT_BEHIND = {
  id: "computer-old",
  name: "ThinkPad",
  had: false,
  notes: 14,
  sessions: 3,
  erasures: 1,
  files: 2,
};
/** Where the files stay. On the tailnet they are only on the computers themselves. */
const STAYS = {
  git: "github.com/maralind/vixi-memory-vault, branches nightbook/7f3a9c21",
  folder: "/Users/mara/Library/Mobile Documents/com~apple~CloudDocs/Vixi Memory/7f3a9c21",
  tailscale: null,
  s3: "vixi-memory at storage.example, under nightbook/7f3a9c21",
};
function checkWords(words) {
  const wrong = words
    .split(" ")
    .find(
      (word) =>
        !"harbour velvet lantern orbit maple quiet copper island thunder pencil meadow glacier ribbon candle forest anchor pepper window marble falcon garden silver compass winter".includes(
          word,
        ) && !NEW_WORDS.includes(word),
    );
  if (wrong === void 0) return {};
  throw new Refusal(
    `“${wrong}” is not one of the recovery words.`,
    "Check how it is spelled.",
    400,
    "words",
  );
}
function offers() {
  return [
    {
      kind: "git",
      ready: true,
      label: "GitHub",
      detail: "Signed in as maralind",
      help: null,
      choices: [],
    },
    {
      kind: "folder",
      ready: true,
      label: "A folder",
      detail: "iCloud Drive, Dropbox",
      help: null,
      choices: [
        {
          label: "iCloud Drive",
          value: "/Users/mara/Library/Mobile Documents/com~apple~CloudDocs",
        },
        {
          label: "Dropbox",
          value: "/Users/mara/Dropbox",
        },
      ],
    },
    {
      kind: "tailscale",
      ready: true,
      label: "Tailscale",
      detail: "This computer is mara-pro",
      help: null,
      choices: [
        {
          label: "mara-air",
          value: "100.64.0.2",
        },
        {
          label: "mara-mini",
          value: "100.64.0.3",
        },
      ],
    },
    {
      kind: "s3",
      ready: true,
      label: "A bucket",
      detail: "Storage online, such as Cloudflare R2, Backblaze B2, MinIO or AWS S3",
      help: null,
      choices: [],
    },
  ];
}
/** A computer that has none of it yet. */
function offersOfNothing() {
  const [git, folder, tailscale, bucket] = offers();
  return [
    {
      ...git,
      ready: false,
      detail: "Not signed in",
      help: "Install `gh` from cli.github.com, or give the address of any private git repository.",
    },
    {
      ...folder,
      detail: "One that both computers can open, such as on a shared drive",
      choices: [],
    },
    {
      ...tailscale,
      ready: false,
      detail: "Tailscale is not installed.",
      help: "Get it from tailscale.com.",
      choices: [],
    },
    bucket,
  ];
}
const WORDS =
  "harbour velvet lantern orbit maple quiet copper island thunder pencil meadow glacier ribbon candle forest anchor pepper window marble falcon garden silver compass winter";
const NEW_WORDS =
  "saddle river ginger tunnel piano cotton beacon walnut ferry mirror pebble summit teapot willow cinder orchid paddle quartz ripple shelter thimble umbrella violet yonder";
export { World };
