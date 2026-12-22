/** Maya Lin does not exist, and neither do her colleagues, repos or employer. */

export type DemoRepo =
  | "repo:nova-api"
  | "repo:pulse-ui"
  | "repo:forge-cli"
  | "repo:atlas-ml"
  | "repo:ledger-core";

/** Things memories are about, beyond the components below. Matched by name in each statement. */
export const NAMED = [
  "Postgres",
  "Redis",
  "NATS",
  "Drizzle",
  "Prisma",
  "Hono",
  "Express",
  "Zod",
  "S3",
  "Stripe",
  "React",
  "Tailwind",
  "CSS Modules",
  "Radix",
  "Storybook",
  "Playwright",
  "Vite",
  "Zustand",
  "Redux",
  "TanStack Query",
  "npm",
  "pnpm",
  "Vitest",
  "Jest",
  "TypeScript",
  "esbuild",
  "PyTorch",
  "Ray",
  "MLflow",
  "Terraform",
  "Kubernetes",
  "Grafana",
  "Fly",
  "CUDA",
  "Parquet",
  "code review",
  "commit messages",
  "pull requests",
  "changelog",
  "standup",
  "focus time",
  "pairing",
  "retros",
  "documentation",
  "naming",
  "ADR log",
  "event sourcing",
  "idempotency",
  "modular monolith",
  "outbox pattern",
  "API v2",
  "feature flags",
  "multi-region",
  "tenancy",
  "Priya",
  "Tomas",
  "Ines",
  "Kofi",
  "Jonas",
  "Sam",
  "Biscuit",
  "Lisbon",
  "Porto",
  "cycling",
  "pottery",
  "Dvorak",
  "Zed",
  "VS Code",
  "Ghostty",
  "espresso",
  "Portuguese",
] as const;

export interface Component {
  readonly repo: DemoRepo;
  readonly name: string;
  /** Month the work began, counted from January 2024. */
  readonly month: number;
  readonly lines: ReadonlyArray<string>;
}

const component = (
  repo: DemoRepo,
  month: number,
  name: string,
  ...lines: ReadonlyArray<string>
): Component => ({ repo, month, name, lines });

/** What the team knows about each part of each repo, and keeps coming back to. */
export const COMPONENTS: ReadonlyArray<Component> = [
  component(
    "repo:nova-api",
    0,
    "auth service",
    "Access tokens from the auth service live 15 minutes, and refresh tokens rotate",
    "Sessions for the auth service live in Redis, never in Postgres",
    "Priya owns the auth service and approves every change to token lifetimes",
    "Password hashing in the auth service uses argon2id with 64 MB of memory",
    "The auth service rejects a reused refresh token and signs out the whole family",
    "Magic links from the auth service expire after ten minutes",
  ),
  component(
    "repo:nova-api",
    0,
    "migrations",
    "Database migrations run through Drizzle Kit in the release job, before traffic moves",
    "Every migration must be reversible; migrations that drop columns ship one release later",
    "Migrations against Postgres take an advisory lock so two deploys cannot race",
    "Large migrations backfill in batches of 5,000 rows",
    "Migrations are tested against a nightly copy of the staging Postgres database",
    "Index creation in migrations always uses CONCURRENTLY",
  ),
  component(
    "repo:nova-api",
    1,
    "billing",
    "Billing talks to Stripe through one adapter, so tests never reach the network",
    "Stripe webhooks for billing are verified, stored and only then processed",
    "Billing amounts are integers in minor units, never floats",
    "Billing retries a failed Stripe charge after one, three and seven days",
    "Tomas is the finance contact for billing questions",
    "Billing proration follows the calendar day, not the hour",
  ),
  component(
    "repo:nova-api",
    1,
    "job queue",
    "The job queue runs on NATS JetStream with one stream per tenant tier",
    "Job queue handlers must be safe to run twice, which is where idempotency keys come in",
    "The job queue parks a message after eight attempts and pages nobody",
    "Job queue payloads are validated with Zod on both ends",
    "The job queue dashboard in Grafana shows lag per consumer",
  ),
  component(
    "repo:nova-api",
    2,
    "search index",
    "The search index is Postgres full text with trigram fallback, not a separate engine",
    "The search index is rebuilt from the outbox pattern, so it can lag by a few seconds",
    "Search index ranking weighs title matches four times over body matches",
    "Synonyms for the search index are kept in a table editors can change",
    "The search index strips accents so Portuguese queries match",
  ),
  component(
    "repo:nova-api",
    3,
    "rate limiter",
    "The rate limiter counts per API key in Redis with a sliding window",
    "Rate limiter responses always carry a Retry-After header",
    "Internal callers skip the rate limiter through a signed header",
    "The rate limiter fails open when Redis is unreachable",
    "Kofi tuned the rate limiter to 600 requests a minute for the free plan",
  ),
  component(
    "repo:nova-api",
    4,
    "file uploads",
    "File uploads go straight to S3 with presigned URLs; the API only records metadata",
    "File uploads over 100 MB use multipart with 16 MB parts",
    "A scanner quarantines file uploads before they are visible to anyone",
    "Orphaned file uploads are swept from S3 every Sunday",
  ),
  component(
    "repo:nova-api",
    6,
    "audit trail",
    "The audit trail is append only and partitioned by month in Postgres",
    "Audit trail rows keep who, what and the request id, but never the payload",
    "The audit trail is exported to Parquet on S3 after thirteen months",
    "Support reads the audit trail through a read-only view",
  ),
  component(
    "repo:nova-api",
    9,
    "notifications",
    "Notifications are grouped for five minutes before an email goes out",
    "Users mute notifications per project, and mentions always get through",
    "Notifications are rendered from React email templates shared with pulse-ui",
    "The notifications worker reads NATS and writes delivery status to Postgres",
  ),
  component(
    "repo:pulse-ui",
    0,
    "design system",
    "The design system wraps Radix primitives and owns every color and radius",
    "Design system components are documented in Storybook before they are used in a screen",
    "Ines leads the design system and signs off new tokens",
    "The design system ships light and dark tokens from one JSON source",
    "Spacing in the design system follows a 4 pixel grid",
    "Icons in the design system are 20 pixels with a 1.5 pixel stroke",
  ),
  component(
    "repo:pulse-ui",
    1,
    "chart kit",
    "The chart kit draws to canvas above 2,000 points and SVG below that",
    "Chart kit colors are checked for color blindness before a release",
    "The chart kit never animates on data refresh, only on first paint",
    "Chart kit tooltips follow the keyboard as well as the pointer",
    "Axis labels in the chart kit use tabular figures",
  ),
  component(
    "repo:pulse-ui",
    2,
    "data layer",
    "The data layer in pulse-ui is TanStack Query; components never call fetch themselves",
    "Server state stays in TanStack Query and Zustand only holds interface state",
    "The data layer retries reads twice and never retries writes",
    "Query keys in the data layer come from one factory file",
    "Optimistic updates in the data layer roll back with a toast",
  ),
  component(
    "repo:pulse-ui",
    2,
    "routing",
    "Routing is file based and every route declares its own loading state",
    "Routing guards check permissions on the server, and the client only hides links",
    "Search params are the source of truth for filters, which routing parses with Zod",
    "Routing prefetches on hover, except on metered connections",
  ),
  component(
    "repo:pulse-ui",
    4,
    "editor canvas",
    "The editor canvas keeps its document in a CRDT so two people can type at once",
    "Undo in the editor canvas is per person, not global",
    "The editor canvas renders only visible blocks and keeps a two screen buffer",
    "Paste into the editor canvas strips styles but keeps links",
    "Kofi wrote the editor canvas selection model and knows its edge cases",
  ),
  component(
    "repo:pulse-ui",
    5,
    "accessibility",
    "Accessibility checks run in Playwright on every route with axe",
    "Accessibility bugs are release blockers, the same as crashes",
    "Every dialog traps focus and returns it, which accessibility tests assert",
    "Accessibility reviews use VoiceOver on Safari and NVDA on Firefox",
    "Reduced motion is respected everywhere, per the accessibility checklist",
  ),
  component(
    "repo:pulse-ui",
    7,
    "bundle budget",
    "The bundle budget is 180 KB of compressed JavaScript for the first route",
    "Vite splits vendor code by route to stay inside the bundle budget",
    "The bundle budget check comments on pull requests with a size diff",
    "Date and chart libraries load lazily to protect the bundle budget",
  ),
  component(
    "repo:pulse-ui",
    10,
    "onboarding flow",
    "The onboarding flow has three steps and can always be skipped",
    "Sample data in the onboarding flow is removed with one click",
    "The onboarding flow is measured by first saved chart, not by completion",
    "Ines tested the onboarding flow with six customers before launch",
  ),
  component(
    "repo:forge-cli",
    3,
    "command parser",
    "The command parser in forge-cli suggests the nearest command on a typo",
    "Every flag in the command parser has a long form; short forms are rare",
    "The command parser prints machine readable output with --json",
    "Help text from the command parser fits in 80 columns",
    "The command parser exits with code 2 for usage errors",
  ),
  component(
    "repo:forge-cli",
    4,
    "plugin host",
    "The plugin host loads plugins in a worker with no network access by default",
    "Plugin host APIs are versioned and stay supported for a year",
    "Jonas maintains the plugin host and its permission prompts",
    "Plugins declare what the plugin host may let them read",
    "The plugin host kills a plugin that blocks for two seconds",
  ),
  component(
    "repo:forge-cli",
    5,
    "release pipeline",
    "The release pipeline publishes from a tag and signs every binary",
    "esbuild bundles forge-cli to a single file in the release pipeline",
    "The release pipeline smoke tests macOS, Linux and Windows before publishing",
    "Beta builds leave the release pipeline every Thursday",
    "The release pipeline writes the changelog from commit messages",
  ),
  component(
    "repo:forge-cli",
    6,
    "template engine",
    "The template engine keeps user edits when a project is regenerated",
    "Templates in the template engine are plain folders with one manifest",
    "The template engine formats generated TypeScript before writing it",
    "Unknown variables make the template engine fail instead of writing blanks",
  ),
  component(
    "repo:forge-cli",
    8,
    "config loader",
    "The config loader merges project, user and environment settings in that order",
    "The config loader validates with Zod and points at the exact line",
    "Secrets never pass through the config loader; it only stores references",
    "forge-cli reads TypeScript config files through the config loader and esbuild",
  ),
  component(
    "repo:forge-cli",
    20,
    "update check",
    "The update check runs once a day in the background and never delays a command",
    "The update check is off in CI and when NO_UPDATE_CHECK is set",
    "Jonas moved the update check to a static file on S3",
    "The update check compares semantic versions and ignores betas",
  ),
  component(
    "repo:atlas-ml",
    8,
    "training loop",
    "The training loop is plain PyTorch with no wrapper framework",
    "Training loop checkpoints go to S3 every 30 minutes and on interruption",
    "Kofi owns the training loop and the learning rate schedule",
    "The training loop logs to MLflow with the git commit attached",
    "Mixed precision is on by default in the training loop",
    "The training loop seeds Python, NumPy and CUDA from one number",
  ),
  component(
    "repo:atlas-ml",
    9,
    "feature store",
    "The feature store is Parquet on S3 with a Postgres catalog",
    "Feature store columns carry an owner and an expiry date",
    "Point in time joins in the feature store prevent label leakage",
    "The feature store refreshes nightly and backfills on demand",
    "Feature store schemas are reviewed like public APIs",
  ),
  component(
    "repo:atlas-ml",
    10,
    "inference gateway",
    "The inference gateway batches requests for up to 8 milliseconds",
    "The inference gateway runs on Kubernetes with one GPU per replica",
    "Models roll out on the inference gateway behind a canary that starts at five percent of traffic",
    "The inference gateway falls back to the previous model on error spikes",
    "Grafana alerts when the inference gateway passes 120 milliseconds at p95",
  ),
  component(
    "repo:atlas-ml",
    11,
    "GPU cluster",
    "The GPU cluster is described in Terraform and nothing is clicked by hand",
    "Ray schedules experiments on the GPU cluster at night when it is cheaper",
    "The GPU cluster scales to zero on weekends",
    "Driver and CUDA versions on the GPU cluster are pinned per image",
    "Priya approves GPU cluster spending above the monthly budget",
  ),
  component(
    "repo:atlas-ml",
    13,
    "evaluation suite",
    "The evaluation suite blocks a model that loses on any protected slice",
    "Evaluation suite datasets are frozen and versioned in S3",
    "The evaluation suite reports confidence intervals, never single numbers",
    "Results from the evaluation suite land in MLflow beside the training run",
    "Humans grade two hundred evaluation suite samples each month",
  ),
  component(
    "repo:atlas-ml",
    15,
    "drift monitor",
    "The drift monitor compares live features with the training window daily",
    "A drift monitor alert opens a task, it does not page anyone",
    "The drift monitor writes its charts to Grafana",
    "Seasonal features are excluded from the drift monitor in December",
  ),
  component(
    "repo:atlas-ml",
    18,
    "labeling queue",
    "The labeling queue sends each sample to two people and settles ties with a third",
    "Labeling queue guidelines live next to the code and are versioned",
    "The labeling queue prefers samples the model is unsure about",
    "Ines designed the labeling queue screen for keyboard use",
  ),
  component(
    "repo:ledger-core",
    1,
    "posting engine",
    "The posting engine in ledger-core writes balanced double entries or nothing",
    "Posting engine entries are immutable; a mistake is fixed with a reversal",
    "The posting engine is built on event sourcing with snapshots every 1,000 events",
    "Posting engine tests are property based and check that debits equal credits",
    "Tomas reviews posting engine rules for each new country",
  ),
  component(
    "repo:ledger-core",
    2,
    "reconciliation",
    "Reconciliation runs at 05:00 UTC against the bank files of the previous day",
    "Reconciliation differences under one cent are booked to a rounding account",
    "Unmatched reconciliation items wait for Tomas in a review list",
    "Reconciliation keeps the original bank file on S3 for ten years",
    "Reconciliation matches on reference first, then on amount and date",
  ),
  component(
    "repo:ledger-core",
    3,
    "currency table",
    "The currency table stores rates with their source and time, never overwriting",
    "Conversions use the currency table rate of the booking date",
    "The currency table supports zero decimal currencies such as JPY",
    "Rates in the currency table come from the central bank feed",
  ),
  component(
    "repo:ledger-core",
    5,
    "month close",
    "The month close locks the period in Postgres so late entries land in the next one",
    "The month close produces a trial balance that Tomas signs",
    "Reopening a period after the month close needs two approvals",
    "The month close takes about forty minutes for the largest tenant",
  ),
];

/** What Maya says when she changes her mind; each step replaces the one before. */
export interface Evolution {
  readonly repo?: DemoRepo;
  readonly steps: ReadonlyArray<readonly [month: number, statement: string]>;
}

export const EVOLUTIONS: ReadonlyArray<Evolution> = [
  {
    steps: [
      [0, "I prefer npm as my package manager"],
      [5, "I prefer pnpm as my package manager, workspaces included"],
    ],
  },
  {
    steps: [
      [0, "I prefer Jest as the test runner"],
      [7, "I prefer Vitest as the test runner; it shares the Vite config"],
    ],
  },
  {
    steps: [
      [0, "I prefer Express for HTTP services"],
      [11, "I prefer Hono for HTTP services, with Zod validators on every route"],
    ],
  },
  {
    steps: [
      [1, "I prefer VS Code as my editor"],
      [16, "I prefer Zed as my editor"],
    ],
  },
  {
    steps: [
      [0, "I prefer light mode while working"],
      [9, "I prefer dark mode while working"],
    ],
  },
  {
    repo: "repo:pulse-ui",
    steps: [
      [0, "Styling in pulse-ui is done with CSS Modules"],
      [6, "Styling in pulse-ui is done with Tailwind and design system tokens"],
    ],
  },
  {
    repo: "repo:pulse-ui",
    steps: [
      [1, "Client state in pulse-ui lives in Redux"],
      [8, "Client state in pulse-ui lives in Zustand, and Redux is gone"],
    ],
  },
  {
    repo: "repo:nova-api",
    steps: [
      [0, "nova-api reaches Postgres through Prisma"],
      [4, "nova-api reaches Postgres through Drizzle, and Prisma was removed"],
    ],
  },
  {
    repo: "repo:nova-api",
    steps: [
      [1, "Production nova-api is hosted on Fly in one region"],
      [22, "Production nova-api is hosted on Kubernetes, which made multi-region possible"],
    ],
  },
  {
    repo: "repo:atlas-ml",
    steps: [
      [9, "Experiments in atlas-ml are tracked in a shared spreadsheet"],
      [12, "Experiments in atlas-ml are tracked in MLflow"],
    ],
  },
  {
    steps: [
      [2, "Our standup is a daily call at 09:30"],
      [14, "Our standup is written, posted before 10:00 in the team channel"],
      [27, "Our standup is written, three days a week"],
    ],
  },
  {
    steps: [
      [3, "Pull requests should stay under 600 changed lines"],
      [19, "Pull requests should stay under 300 changed lines, split by reviewer"],
    ],
  },
];

/** About Maya and how she works. Kept short: these are what an agent reads first. */
export const PERSONAL: ReadonlyArray<readonly [month: number, statement: string, slot?: string]> = [
  [0, "My name is Maya Lin", "identity.name"],
  [0, "My timezone is Europe/Lisbon", "identity.timezone"],
  [0, "I work as a staff engineer across product and platform", "identity.role"],
  [0, "I live in Lisbon with Sam and our cat Biscuit", "identity.home"],
  [1, "I speak English and Portuguese, and I write code comments in English", "identity.language"],
  [1, "I type on a Dvorak layout, so avoid QWERTY shortcut advice", "identity.keyboard"],
  [2, "I have low vision in bright light; give charts strong contrast", "identity.accessibility"],
  [2, "Sam and I are in Porto every other weekend"],
  [3, "I take pottery classes in Lisbon on Wednesday evenings"],
  [4, "I commute by bike; cycling days are Tuesday and Thursday"],
  [6, "Biscuit needs feeding at 18:30, so I stop work before then"],
  [7, "I like a short espresso before focus time in the morning"],
  [10, "Sam runs a pottery studio in Porto"],
  [13, "I am training for a long cycling trip from Lisbon to Porto"],
  [15, "I read Portuguese news with an espresso on weekends"],
  [20, "Biscuit travels with us to Porto in a cycling trailer"],
  [26, "Sam and I moved the pottery wheel to our place in Lisbon"],
  [2, "I like Ghostty with a large font on every machine"],
  [5, "My focus time is 08:00 to 11:00; never suggest meetings then"],
  [6, "I want the answer first and the reasoning after it"],
  [8, "I like one recommendation, not a list of five options"],
];

/** Rules of work, true in every repo. */
export const WORKFLOW: ReadonlyArray<readonly [month: number, statement: string]> = [
  [0, "Always write commit messages in the imperative, with the reason in the body"],
  [0, "Never merge pull requests with a failing check, even a flaky one"],
  [1, "Code review comments should say whether they block or not"],
  [1, "Every code review gets a first answer within one working day"],
  [2, "Use early returns over nested conditions; naming should carry the intent"],
  [2, "Naming avoids abbreviations unless the whole team says them out loud"],
  [3, "Documentation lives beside the code it describes"],
  [3, "Every changelog entry is written for users, not for the team"],
  [4, "Pairing beats a long code review when a change is confusing"],
  [5, "Commit messages reference the decision in the ADR log when there is one"],
  [6, "Retros end with one change we try, and documentation of what we dropped"],
  [7, "Pull requests start with the problem and end with how it was verified"],
  [8, "Pairing sessions stay under ninety minutes and rotate the keyboard"],
  [9, "Naming changes go in their own pull requests"],
  [11, "Prefer deleting code over adding options, and say so in the changelog"],
  [12, "Code review looks at tests first, then at naming, then at the change"],
  [14, "Documentation examples must compile in CI"],
  [16, "Focus time is never booked for pairing or retros"],
  [18, "Commit messages stay under 72 characters in the first line"],
  [21, "Ask before adding a dependency; pull requests list its size and license"],
  [24, "Retros happen every second Friday, right after pairing"],
  [28, "Agents may open pull requests, but a person always does the code review"],
];

/** Decisions that cross repos. */
export const ARCHITECTURE: ReadonlyArray<readonly [month: number, statement: string]> = [
  [0, "We decided on a modular monolith over services until a team needs to deploy alone"],
  [1, "Big choices are written in the ADR log with the options we rejected"],
  [1, "We decided that every write endpoint takes an idempotency key"],
  [2, "The outbox pattern moves events out of a transaction; dual writes are banned"],
  [3, "The modular monolith keeps one schema per module and no joins across them"],
  [4, "We chose event sourcing for money and nowhere else"],
  [6, "Tenancy is a column with row level security, not a database per customer"],
  [8, "Feature flags expire after 90 days, and the ADR log records the long lived ones"],
  [10, "API v2 is additive: fields are never renamed, only deprecated"],
  [12, "We decided API v2 pages with cursors and drops offsets"],
  [14, "Tenancy checks run in the modular monolith and again in API v2"],
  [17, "The outbox pattern and idempotency together make retries boring"],
  [21, "We chose active-passive for multi-region; tenancy decides the home region"],
  [24, "Feature flags guard every multi-region failover step"],
  [27, "API v2 replaces the first version in June 2026, as the ADR log says"],
  [30, "Event sourcing stays out of multi-region until snapshots are portable"],
];

/** What ties one repo to another; the reason their maps grow together. */
export const CROSS_REPO: ReadonlyArray<
  readonly [month: number, repo: DemoRepo, statement: string]
> = [
  [
    3,
    "repo:forge-cli",
    "forge-cli publishes the design system for pulse-ui from one release pipeline",
  ],
  [4, "repo:pulse-ui", "New pulse-ui screens start from the forge-cli template engine"],
  [5, "repo:forge-cli", "The forge-cli plugin host loads the Storybook preview for pulse-ui"],
  [7, "repo:pulse-ui", "forge-cli checks the pulse-ui bundle budget before a release"],
  [8, "repo:forge-cli", "The changelog of the design system is written by forge-cli"],
  [10, "repo:pulse-ui", "pulse-ui and forge-cli share one TypeScript config and one Vite preset"],
  [13, "repo:forge-cli", "The template engine in forge-cli scaffolds routing for pulse-ui"],
  [15, "repo:pulse-ui", "forge-cli runs the accessibility audit on every pulse-ui preview"],
  [18, "repo:forge-cli", "The release pipeline in forge-cli waits for Playwright runs of pulse-ui"],
  [22, "repo:pulse-ui", "Jonas and Ines pair on what forge-cli generates for pulse-ui"],
  [25, "repo:forge-cli", "The config loader of forge-cli reads the pulse-ui design system tokens"],
  [
    2,
    "repo:nova-api",
    "nova-api billing sends every charge to ledger-core through the outbox pattern",
  ],
  [4, "repo:nova-api", "The audit trail in nova-api stores the ledger-core entry id"],
  [6, "repo:nova-api", "nova-api and ledger-core share one Postgres cluster but not one schema"],
  [8, "repo:nova-api", "Reconciliation compares Stripe payouts from nova-api with ledger-core"],
  [
    10,
    "repo:nova-api",
    "Billing in nova-api closes its books when the ledger-core month close ends",
  ],
  [
    26,
    "repo:nova-api",
    "The job queue in nova-api replays what the ledger-core posting engine rejects",
  ],
  [
    27,
    "repo:nova-api",
    "Billing in nova-api reads exchange rates from the ledger-core currency table",
  ],
];

/** One thing noticed again and again: what compression folds into a single insight. */
export const RESTATED: ReadonlyArray<{
  readonly repo: DemoRepo | null;
  readonly month: number;
  readonly lines: ReadonlyArray<string>;
}> = [
  {
    repo: "repo:nova-api",
    month: 8,
    lines: [
      "Slow billing pages came from missing Postgres indexes on foreign keys",
      "Missing Postgres indexes on foreign keys made the billing pages slow again",
      "The slow billing report came down to missing Postgres indexes on foreign keys",
      "Billing exports were slow from missing Postgres indexes on foreign keys",
      "Missing indexes on Postgres foreign keys were behind slow billing search",
    ],
  },
  {
    repo: "repo:pulse-ui",
    month: 9,
    lines: [
      "Chart kit flicker came from new array props on every React render",
      "New array props on every React render made the chart kit flicker again",
      "The chart kit flicker on filters was new array props on every React render",
      "Dashboard flicker in the chart kit came from new array props every React render",
      "New array props every React render caused chart kit flicker in Storybook",
    ],
  },
  {
    repo: "repo:forge-cli",
    month: 13,
    lines: [
      "Plugin host crashes on Windows came from unescaped spaces in paths",
      "Unescaped spaces in paths crashed the plugin host on Windows again",
      "The plugin host crash on Windows runners was unescaped spaces in paths",
      "Windows plugin host crashes with unescaped spaces in paths hit two customers",
      "Unescaped spaces in Windows paths crashed the plugin host during install",
    ],
  },
  {
    repo: "repo:atlas-ml",
    month: 16,
    lines: [
      "Training loop stalls came from Parquet files that were too small",
      "Parquet files that were too small stalled the training loop again",
      "The training loop stalls on Ray came from Parquet files that were too small",
      "Nightly training loop stalls came from Parquet files being too small",
      "Too small Parquet files stalled the training loop on the new images",
    ],
  },
  {
    repo: "repo:nova-api",
    month: 23,
    lines: [
      "Notifications arrived late because NATS consumers shared one connection",
      "NATS consumers shared one connection, so notifications arrived late again",
      "Late notifications in Porto came from NATS consumers that shared one connection",
      "Notifications arrived late while NATS consumers shared one connection on staging",
      "One shared connection for NATS consumers made notifications arrive late",
    ],
  },
];

/** Named relationships, drawn as labelled links on the map. */
export const RELATIONS: ReadonlyArray<readonly [from: string, predicate: string, to: string]> = [
  ["nova-api", "stores data in", "Postgres"],
  ["nova-api", "serves", "pulse-ui"],
  ["pulse-ui", "is built with", "React"],
  ["forge-cli", "is written in", "TypeScript"],
  ["atlas-ml", "trains with", "PyTorch"],
  ["ledger-core", "uses", "event sourcing"],
  ["billing", "posts to", "ledger-core"],
  ["Sam", "teaches", "pottery"],
  ["GPU cluster", "runs", "Ray"],
  ["forge-cli", "releases", "pulse-ui"],
  ["release pipeline", "publishes", "design system"],
  ["template engine", "scaffolds", "routing"],
  ["forge-cli", "checks", "bundle budget"],
  ["plugin host", "loads", "Storybook"],
  ["forge-cli", "audits", "accessibility"],
  ["forge-cli", "is bundled with", "Vite"],
  ["pulse-ui", "is written in", "TypeScript"],
  ["config loader", "reads", "design system"],
  ["release pipeline", "runs", "Playwright"],
  ["template engine", "scaffolds", "onboarding flow"],
  ["plugin host", "renders", "chart kit"],
  ["forge-cli", "generates types for", "data layer"],
  ["changelog", "covers", "design system"],
  ["nova-api", "posts charges to", "ledger-core"],
  ["audit trail", "references", "ledger-core"],
  ["ledger-core", "stores data in", "Postgres"],
  ["reconciliation", "reads payouts from", "Stripe"],
  ["billing", "closes with", "month close"],
  ["outbox pattern", "feeds", "posting engine"],
  ["job queue", "retries", "posting engine"],
];

/** The queries the demo types into the Recall Simulator. */
export const DEMO_QUERIES: ReadonlyArray<{
  readonly query: string;
  readonly repo: DemoRepo | null;
  /** A word the right answer contains; the manifest records the rank of the first memory with it. */
  readonly expect: string;
}> = [
  {
    query: "Which package manager should I use for this repo?",
    repo: "repo:pulse-ui",
    expect: "pnpm",
  },
  {
    query: "How do we handle database migrations in nova-api?",
    repo: "repo:nova-api",
    expect: "migrations",
  },
  { query: "What should new HTTP services be built on?", repo: "repo:nova-api", expect: "Hono" },
  { query: "What happens in the month close?", repo: "repo:ledger-core", expect: "month close" },
  { query: "What do we use for experiment tracking?", repo: "repo:atlas-ml", expect: "MLflow" },
  { query: "When should meetings be avoided?", repo: null, expect: "focus time" },
];

/** Worth a line at the time, never asked about again: these fade and are archived. */
export const PASSING_NOTES: ReadonlyArray<string> = [
  "{person} paired with me on {c} and we removed {n} percent of its code",
  "The demo of {c} for {customer} led to two feature requests",
  "{customer} asked for a weekly summary from {c}",
  "{person} profiled {c} and made it {n} percent faster",
  "Support questions about {c} dropped after the {month} release",
  "{person} wrote the first runbook for {c}",
  "The {month} incident in {c} was fixed by a configuration change",
  "The first rewrite of {c} took {n} days and was worth it",
];
export const PASSING_NOTES_PER_COMPONENT = 7;
export const CUSTOMERS = ["Northwind", "Bluefin", "Tidal Forge", "Juniper Works", "Halcyon"];
export const COLLEAGUES = ["Priya", "Tomas", "Ines", "Kofi", "Jonas"];
