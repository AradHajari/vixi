// Arranges the README of a tool as its guide in the docs. The words stay those of the README; the order and the frames
// are those of the tool's page on tavix.dev: title, benchmark, what it does, films, then the rest. With `benchmarkFirst`
// off, the benchmark stays where the README has it. Styles: ../tool-guide.css.

const isText = (block) => !/^(<|!\[|- |\||```|_)/.test(block);
const section = (body, kind) =>
  `<section class="tool-part${kind ? ` ${kind}` : ""}">\n\n${body.trim()}\n\n</section>`;

/** `| Video | Model | Tokens |` with a row for each film, as facts by title. Numbers are the columns set to the right. */
function filmFacts(table) {
  const [names, rules, ...rows] = table.split("\n").map((line) =>
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
  return new Map(
    rows.map(([title, ...cells]) => {
      const facts = cells.map((value, i) => ({
        value,
        name: names[i + 1],
        isNumber: rules[i + 1].endsWith(":"),
      }));
      return [title, facts];
    }),
  );
}

/** Each film with its own heading, text and numbers, instead of a table and "above" and "below". */
function withFilms(blocks, videos) {
  const table = blocks.find((block) => block.startsWith("| Video"));
  const facts = filmFacts(table);
  const films = [];
  const before = [];
  for (const block of blocks) {
    if (block === table || block.startsWith("<video")) continue;
    const [opening, title] = /^\*\*(.+?)\*\*\s+\([^)]*\)\.\s+/.exec(block) ?? [];
    if (facts.has(title))
      films.push({ title, facts: facts.get(title), text: [block.slice(opening.length)] });
    else (films.at(-1)?.text ?? before).push(block);
  }
  if (films.length !== facts.size || films.length !== videos.length)
    throw new Error(
      `${facts.size} films in the table, ${films.length} described, ${videos.length} videos`,
    );
  const drawn = films.map(({ title, facts, text }, i) => {
    const words = facts.filter((fact) => !fact.isNumber).map((fact) => fact.value);
    const numbers = facts
      .filter((fact) => fact.isNumber)
      .map(({ name, value }) => `<div><dt>${name}</dt><dd>${value}</dd></div>`);
    return `<div class="tool-film">

${videos[i]}

<div>

### ${title}

${text.join("\n\n")}

<p class="tool-note">${words.join(" · ")}</p>

</div>

<dl>${numbers.join("")}</dl>

</div>`;
  });
  return [...before, ...drawn].join("\n\n");
}

export function toolGuide(
  readme,
  { repository, page, pageLink = "Watch the demos", install, benchmarkFirst = true },
) {
  const [intro, ...parts] = readme.trim().split(/\n(?=## )/);
  const blocks = intro.trim().split(/\n{2,}/);
  const heroLength = blocks.findIndex((block) => !isText(block));
  const [lead, ...notes] = blocks.slice(0, heroLength);
  let rest = blocks.slice(heroLength);

  const filmsAt = parts.findIndex((part) => part.includes("\n| Video"));
  if (filmsAt >= 0) {
    const films = parts[filmsAt].trim().split(/\n{2,}/);
    const videos = [...rest, ...films].filter((block) => block.startsWith("<video"));
    rest = rest.filter((block) => !block.startsWith("<video"));
    parts[filmsAt] = withFilms(films, videos);
  }
  const isBenchmark = (part) => part.startsWith("## Benchmark\n");
  const first = benchmarkFirst ? parts.filter(isBenchmark) : [];
  const others = parts.filter((part) => !first.includes(part));

  return `<header class="tool-hero">

${lead}

<p class="tool-actions"><a href="${repository}">Read the code</a><a href="${install}">Install it</a><a href="${page}">${pageLink}</a></p>

${notes.join("\n\n")}

</header>

${[
  ...first.map((part) => section(part, "tool-benchmark")),
  // In a card the bold words stand on a line of their own, so a colon after them would start the next one.
  section(
    rest
      .join("\n\n")
      .replace(
        /^- \*\*(.+?)\*\*: (.)/gm,
        (_, name, first) => `- **${name}.** ${first.toUpperCase()}`,
      ),
    "tool-cards",
  ),
  ...others.map((part) => section(part, isBenchmark(part) && "tool-benchmark")),
].join("\n\n")}
`;
}
