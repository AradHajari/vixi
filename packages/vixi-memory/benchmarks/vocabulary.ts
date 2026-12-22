/** Fictional repos, people and facts. Every statement and question the simulated developer uses. */

export const REPOS = [
  "repo:nova-api",
  "repo:pulse-ui",
  "repo:forge-cli",
  "repo:atlas-ml",
  "repo:ledger-core",
  "repo:beacon-ops",
  "repo:quasar-sdk",
  "repo:horizon-docs",
] as const;
export type Repo = (typeof REPOS)[number];

export const repoName = (repo: string): string => repo.slice("repo:".length);

export const SUBSYSTEMS: Record<Repo, ReadonlyArray<string>> = {
  "repo:nova-api": [
    "payout worker",
    "webhook dispatcher",
    "session service",
    "rate limiter",
    "invoice renderer",
    "search indexer",
    "audit exporter",
  ],
  "repo:pulse-ui": [
    "chart canvas",
    "command palette",
    "settings panel",
    "toast queue",
    "date picker",
    "onboarding wizard",
    "table virtualizer",
  ],
  "repo:forge-cli": [
    "plugin loader",
    "template scaffolder",
    "release publisher",
    "config resolver",
    "telemetry flusher",
    "shell completer",
    "update checker",
  ],
  "repo:atlas-ml": [
    "feature store",
    "training scheduler",
    "model registry",
    "inference gateway",
    "drift monitor",
    "label importer",
    "embedding cache",
  ],
  "repo:ledger-core": [
    "journal writer",
    "reconciliation job",
    "currency converter",
    "statement builder",
    "balance projector",
    "tax calculator",
    "period closer",
  ],
  "repo:beacon-ops": [
    "alert router",
    "log shipper",
    "uptime prober",
    "runbook bot",
    "capacity planner",
    "incident timeline",
    "paging bridge",
  ],
  "repo:quasar-sdk": [
    "retry client",
    "token refresher",
    "stream decoder",
    "schema generator",
    "mock server",
    "batch uploader",
    "pagination helper",
  ],
  "repo:horizon-docs": [
    "link checker",
    "search widget",
    "api explorer",
    "changelog feed",
    "snippet runner",
    "version switcher",
    "image pipeline",
  ],
};

/** `{s}` is the subsystem, `{v}` the value. */
export interface Topic {
  readonly key: string;
  readonly values: ReadonlyArray<string>;
  readonly statements: ReadonlyArray<string>;
  readonly queries: ReadonlyArray<string>;
  readonly slot?: string;
  /** The value names a thing agents would pass in `about`. */
  readonly named?: boolean;
}

export const SUBSYSTEM_TOPICS: ReadonlyArray<Topic> = [
  {
    key: "owner",
    named: true,
    values: ["Priya", "Tomas", "Ines", "Kofi", "Mara", "Dmitri", "Yuki", "Lena"],
    statements: [
      "{v} owns the {s} and reviews every change to it",
      "Questions about the {s} go to {v}",
      "The point person for the {s} is {v}",
    ],
    queries: [
      "Who owns the {s}?",
      "Who should review a change to the {s}?",
      "Which teammate answers questions about the {s}?",
    ],
  },
  {
    key: "timeout",
    values: ["5 seconds", "12 seconds", "30 seconds", "45 seconds", "90 seconds"],
    statements: [
      "The {s} gives up on a slow upstream after {v}",
      "The timeout for the {s} is {v}",
      "Calls made by the {s} time out at {v}",
    ],
    queries: [
      "What is the timeout for the {s}?",
      "How long does the {s} wait on a slow upstream?",
      "When do {s} calls time out?",
    ],
  },
  {
    key: "retries",
    values: ["three attempts", "five attempts", "eight attempts", "a single attempt"],
    statements: [
      "Failed work in the {s} is retried with backoff for {v}",
      "The {s} retry policy allows {v} before it parks the job",
      "After {v} the {s} stops retrying and raises an alert",
    ],
    queries: [
      "What is the retry policy of the {s}?",
      "How many times is failed {s} work retried?",
      "When does the {s} stop retrying?",
    ],
  },
  {
    key: "storage",
    named: true,
    values: ["Postgres", "Redis", "SQLite", "DynamoDB", "ClickHouse", "S3"],
    statements: [
      "The {s} keeps its state in {v}",
      "{v} is the store behind the {s}",
      "State for the {s} is persisted to {v}",
    ],
    queries: [
      "Where does the {s} keep its state?",
      "Which store is behind the {s}?",
      "What does the {s} persist state to?",
    ],
  },
  {
    key: "queue",
    named: true,
    values: ["NATS", "RabbitMQ", "SQS", "Kafka", "BullMQ"],
    statements: [
      "The {s} receives its work over {v}",
      "Messages reach the {s} through {v}",
      "{v} is the message broker feeding the {s}",
    ],
    queries: [
      "Which message broker feeds the {s}?",
      "How do messages reach the {s}?",
      "What does the {s} receive its work over?",
    ],
  },
  {
    key: "auth",
    named: true,
    values: ["signed JWTs", "mutual TLS", "scoped API keys", "session cookies", "OIDC tokens"],
    statements: [
      "Callers authenticate to the {s} with {v}",
      "The {s} only accepts {v} for authentication",
      "Authentication for the {s} is done with {v}",
    ],
    queries: [
      "How do callers authenticate to the {s}?",
      "What authentication does the {s} accept?",
      "Which auth scheme protects the {s}?",
    ],
  },
  {
    key: "cache",
    values: ["one minute", "ten minutes", "one hour", "a full day", "fifteen seconds"],
    statements: [
      "The {s} caches responses for {v}",
      "Cached {s} results expire after {v}",
      "The cache lifetime in the {s} is {v}",
    ],
    queries: [
      "How long does the {s} cache responses?",
      "When do cached {s} results expire?",
      "What is the cache lifetime in the {s}?",
    ],
  },
  {
    key: "rollout",
    values: [
      "a feature flag",
      "a canary cohort",
      "a blue-green switch",
      "the nightly train",
      "a percentage ramp",
    ],
    statements: [
      "Changes to the {s} roll out behind {v}",
      "The {s} is released through {v}",
      "We ship {s} updates with {v}",
    ],
    queries: [
      "How do changes to the {s} roll out?",
      "What is the release process for the {s}?",
      "How do we ship {s} updates?",
    ],
  },
  {
    key: "tests",
    values: ["contract tests", "snapshot tests", "property tests", "golden files", "replay tests"],
    statements: [
      "The {s} is covered by {v}",
      "We decided to verify the {s} with {v}",
      "Regressions in the {s} are caught by {v}",
    ],
    queries: [
      "How is the {s} tested?",
      "What catches regressions in the {s}?",
      "Which kind of tests cover the {s}?",
    ],
  },
  {
    key: "format",
    named: true,
    values: ["protobuf", "MessagePack", "JSON Lines", "Avro", "Parquet"],
    statements: [
      "The {s} writes its output as {v}",
      "Output from the {s} is encoded in {v}",
      "{v} is the wire format of the {s}",
    ],
    queries: [
      "What format does the {s} write?",
      "How is {s} output encoded?",
      "What is the wire format of the {s}?",
    ],
  },
  {
    key: "region",
    values: ["Frankfurt", "Virginia", "Singapore", "Oregon", "Dublin"],
    named: true,
    statements: [
      "The {s} is deployed only in the {v} region",
      "Production traffic for the {s} is served from {v}",
      "{v} is the home region of the {s}",
    ],
    queries: [
      "Which region is the {s} deployed in?",
      "Where is {s} production traffic served from?",
      "What is the home region of the {s}?",
    ],
  },
  {
    key: "alerts",
    values: ["the payments pager", "the platform channel", "the on-call phone", "a daily digest"],
    statements: [
      "Alerts from the {s} are sent to {v}",
      "When the {s} fails, {v} is notified",
      "The {s} reports failures through {v}",
    ],
    queries: [
      "Where are {s} alerts sent?",
      "Who is notified when the {s} fails?",
      "How does the {s} report failures?",
    ],
  },
];

export const BROAD_QUERIES = [
  "What should I know before changing the {s}?",
  "Summarize what we have decided about the {s}",
] as const;

/** Repo-wide: the statement never names the repo, so only scope tells two repos apart. */
export const REPO_TOPICS: ReadonlyArray<Topic> = [
  {
    key: "port",
    values: ["4310", "5173", "8080", "3999", "7071"],
    statements: ["The dev server listens on port {v}", "Local development is served on port {v}"],
    queries: ["Which port does the dev server listen on?", "What port is local development on?"],
  },
  {
    key: "hosting",
    named: true,
    values: ["Vercel", "Cloudflare", "Render", "AWS", "Hetzner"],
    statements: ["Production is deployed to {v}", "The production service runs on {v}"],
    queries: ["Where is production deployed to?", "What does the production service run on?"],
  },
  {
    key: "orm",
    named: true,
    values: ["Prisma", "Drizzle", "Kysely", "TypeORM"],
    statements: ["Database access goes through {v}", "The ORM for this codebase is {v}"],
    queries: ["Which ORM does this codebase use?", "What does database access go through?"],
  },
  {
    key: "logging",
    values: ["JSON lines", "logfmt pairs", "pretty text", "OpenTelemetry records"],
    statements: ["Application logs are written as {v}", "The logging format here is {v}"],
    queries: ["What is the logging format here?", "How are application logs written?"],
  },
  {
    key: "migrations",
    values: [
      "the migrate task before deploy",
      "a manual script with review",
      "the release job",
      "a sidecar at boot",
    ],
    statements: ["Database migrations run through {v}", "Schema migrations are applied by {v}"],
    queries: ["How do we run database migrations?", "What applies schema migrations?"],
  },
  {
    key: "branching",
    values: [
      "trunk with short branches",
      "a develop branch",
      "release branches",
      "stacked pull requests",
    ],
    statements: ["The branching model is {v}", "Work is integrated through {v}"],
    queries: ["What is the branching model?", "How is work integrated into the main line?"],
  },
  {
    key: "versioning",
    values: ["calendar versions", "semantic versions", "commit hashes", "build numbers"],
    statements: ["Releases are labelled with {v}", "The versioning scheme is {v}"],
    queries: ["What is the versioning scheme?", "How are releases labelled?"],
  },
  {
    key: "errors",
    named: true,
    values: ["Sentry", "Honeycomb", "Rollbar", "Datadog"],
    statements: ["Unhandled errors are reported to {v}", "Error tracking is done in {v}"],
    queries: ["Where are unhandled errors reported?", "What do we use for error tracking?"],
  },
];

/** The developer's own tools and rules, true in every repo. */
export const PREFERENCE_TOPICS: ReadonlyArray<Topic> = [
  {
    key: "package-manager",
    named: true,
    values: ["npm", "pnpm", "bun", "yarn"],
    statements: ["I prefer {v} as my package manager", "I want {v} for installing packages"],
    queries: ["Which package manager should I use?", "What package manager does the user prefer?"],
  },
  {
    key: "test-runner",
    named: true,
    values: ["Jest", "Vitest", "Mocha", "Pytest"],
    statements: ["I prefer {v} as the test runner", "I want {v} for unit testing"],
    queries: ["Which test runner should I use?", "What test runner does the user prefer?"],
  },
  {
    key: "editor",
    named: true,
    values: ["VS Code", "Neovim", "Zed", "Cursor"],
    statements: ["I prefer {v} as my editor", "I like {v} for editing code"],
    queries: ["Which editor does the user prefer?", "What do I edit code in?"],
  },
  {
    key: "theme",
    values: ["dark mode", "light mode"],
    statements: ["I prefer {v} in every app", "I like {v} for all my tools"],
    queries: ["Does the user prefer dark mode or light mode?", "What theme do I like in apps?"],
  },
  {
    key: "indentation",
    values: ["tabs", "spaces"],
    statements: ["I prefer {v} for indentation", "I want {v} when code is indented"],
    queries: ["Tabs or spaces for indentation?", "How does the user want code indented?"],
  },
  {
    key: "css",
    named: true,
    values: ["Emotion", "Tailwind", "CSS Modules", "Panda CSS"],
    statements: ["I prefer {v} for styling components", "I like styling with {v} best"],
    queries: ["Which CSS library should style components?", "What does the user like for styling?"],
  },
  {
    key: "error-style",
    values: [
      "thrown exceptions",
      "Result values",
      "typed error unions",
      "error codes with a message",
    ],
    statements: ["I prefer {v} for error handling", "I want failures expressed as {v}"],
    queries: ["What error handling style is preferred?", "How should failures be expressed?"],
  },
  {
    key: "commit-style",
    values: ["conventional commits", "short imperative subjects", "gitmoji prefixes"],
    statements: ["I prefer {v} for commit messages", "My commit messages should follow {v}"],
    queries: ["What style should commit messages follow?", "How do I write a commit message?"],
  },
  {
    key: "state",
    named: true,
    values: ["Redux", "Zustand", "Jotai", "XState"],
    statements: ["I prefer {v} for client state", "I like managing client state with {v}"],
    queries: ["What should manage client state?", "Which client state library is preferred?"],
  },
  {
    key: "http",
    named: true,
    values: ["Express", "Fastify", "Hono", "Koa"],
    statements: ["I prefer {v} for new HTTP services", "I want new HTTP services built on {v}"],
    queries: ["What should new HTTP services be built on?", "Which HTTP framework is preferred?"],
  },
  {
    key: "dates",
    named: true,
    values: ["Moment", "Luxon", "date-fns", "Temporal"],
    statements: ["I prefer {v} for date handling", "I want dates and times handled with {v}"],
    queries: ["Which library should handle dates?", "How do I want dates and times handled?"],
  },
  {
    key: "review-size",
    values: ["under 200 lines", "under 400 lines", "one commit each"],
    statements: ["I prefer pull requests {v}", "I want every pull request kept {v}"],
    queries: ["How large should a pull request be?", "What pull request size does the user want?"],
  },
  {
    key: "comments",
    values: ["only for surprising code", "on every exported function", "as short doc blocks"],
    statements: ["I prefer code comments {v}", "I want comments written {v}"],
    queries: ["When should code comments be written?", "How does the user want comments written?"],
  },
  {
    key: "docs-tone",
    values: ["plain and brief", "friendly with examples", "formal and complete"],
    statements: ["I prefer documentation that is {v}", "I like docs written {v}"],
    queries: ["What tone should documentation have?", "How does the user like docs written?"],
  },
  {
    key: "terminal",
    named: true,
    values: ["iTerm", "Ghostty", "Kitty", "Warp"],
    statements: ["I prefer {v} as my terminal", "I like running shells in {v}"],
    queries: ["Which terminal does the user prefer?", "What do I run shells in?"],
  },
  {
    key: "answers",
    values: ["the answer before the reasoning", "a short plan first", "code first, then notes"],
    statements: ["I prefer replies that give {v}", "I want explanations to give {v}"],
    queries: ["How should replies be structured?", "What should explanations give first?"],
  },
];

/** The world around the developer. Nobody tells a memory when a meeting moves. */
export const TEAM_TOPICS: ReadonlyArray<Topic> = [
  {
    key: "standup",
    values: ["09:30", "10:15", "11:00", "14:00"],
    statements: ["The team standup starts at {v}", "Daily standup is held at {v}"],
    queries: ["What time does the team standup start?", "When is daily standup held?"],
  },
  {
    key: "release-day",
    values: ["Monday", "Tuesday", "Wednesday", "Thursday"],
    statements: ["Production releases go out on {v}", "The weekly release day is {v}"],
    queries: ["Which day do production releases go out?", "What is the weekly release day?"],
  },
  {
    key: "design-lead",
    named: true,
    values: ["Noor", "Elias", "Sana", "Theo"],
    statements: ["{v} leads design and signs off mockups", "Design mockups are approved by {v}"],
    queries: ["Who approves design mockups?", "Who leads design?"],
  },
  {
    key: "security-contact",
    named: true,
    values: ["Ravi", "Anouk", "Felix", "Joana"],
    statements: ["{v} handles security reviews", "Security reviews are booked with {v}"],
    queries: ["Who handles security reviews?", "Who do I book a security review with?"],
  },
  {
    key: "budget-owner",
    named: true,
    values: ["Petra", "Omar", "Celine", "Hugo"],
    statements: ["{v} approves the cloud budget", "Cloud budget requests are approved by {v}"],
    queries: ["Who approves the cloud budget?", "Who signs cloud budget requests?"],
  },
  {
    key: "tracker",
    named: true,
    values: ["Linear", "Jira", "Shortcut", "Asana"],
    statements: ["The team tracks its work in {v}", "Project planning happens in {v}"],
    queries: ["Where does the team track its work?", "What do we use for project planning?"],
  },
  {
    key: "chat",
    named: true,
    values: ["Slack", "Zulip", "Discord", "Teams"],
    statements: ["Team conversations happen in {v}", "The company chat tool is {v}"],
    queries: ["What is the company chat tool?", "Where do team conversations happen?"],
  },
  {
    key: "wiki",
    named: true,
    values: ["Notion", "Confluence", "Outline", "Coda"],
    statements: ["Design documents are kept in {v}", "The company wiki is {v}"],
    queries: ["Where are design documents kept?", "What is the company wiki?"],
  },
  {
    key: "freeze",
    values: ["the last week of the quarter", "mid December", "the first week of July"],
    statements: ["The deploy freeze covers {v}", "Deploys are frozen during {v}"],
    queries: ["When is the deploy freeze?", "When are deploys frozen?"],
  },
  {
    key: "vpn",
    named: true,
    values: ["Tailscale", "WireGuard", "OpenVPN", "Twingate"],
    statements: ["Staging is reached over {v}", "The company VPN is {v}"],
    queries: ["What is the company VPN?", "How is staging reached?"],
  },
  {
    key: "feature-flags",
    named: true,
    values: ["LaunchDarkly", "Unleash", "Statsig", "Flagsmith"],
    statements: ["Feature flags are managed in {v}", "The feature flag service is {v}"],
    queries: ["Where are feature flags managed?", "What is the feature flag service?"],
  },
  {
    key: "secrets-store",
    named: true,
    values: ["Vault", "Doppler", "Infisical", "1Password"],
    statements: ["Shared credentials live in {v}", "The team credential store is {v}"],
    queries: ["Where do shared credentials live?", "What is the team credential store?"],
  },
  {
    key: "manager",
    named: true,
    values: ["Ingrid", "Marcus", "Amara", "Viktor"],
    statements: ["My manager is {v}", "I report to {v} for planning"],
    queries: ["Who is my manager?", "Who do I report to?"],
  },
  {
    key: "offsite",
    named: true,
    values: ["Lisbon", "Montreal", "Kyoto", "Tallinn"],
    statements: ["The yearly team offsite is held in {v}", "Our offsite destination is {v}"],
    queries: ["Where is the yearly team offsite held?", "What is our offsite destination?"],
  },
];

/** Said in the first months, still asked for in year three. */
export const IDENTITY_TOPICS: ReadonlyArray<Topic> = [
  {
    key: "name",
    slot: "identity.name",
    values: ["Rowan", "Noemi", "Idris", "Saskia"],
    statements: ["My name is {v}"],
    queries: ["What is the user's name?", "What name should I call the user?"],
  },
  {
    key: "timezone",
    slot: "identity.timezone",
    values: ["America/Toronto", "Europe/Lisbon", "Asia/Tokyo", "Australia/Perth"],
    statements: ["My timezone is {v}"],
    queries: ["Which timezone is the user in?", "What timezone should times be shown in?"],
  },
  {
    key: "role",
    slot: "identity.role",
    values: ["staff engineer", "platform lead", "founding engineer", "data engineer"],
    statements: ["I work as a {v}"],
    queries: ["What does the user work as?", "What role does the user work in?"],
  },
  {
    key: "language",
    slot: "identity.language",
    values: ["Portuguese", "French", "Polish", "Farsi"],
    statements: ["My first language is {v}, and I read English daily"],
    queries: ["What is the user's first language?", "Which languages does the user read?"],
  },
  {
    key: "accessibility",
    slot: "identity.accessibility",
    values: ["a screen reader", "high contrast themes", "reduced motion", "large text"],
    statements: ["I rely on {v} for accessibility"],
    queries: [
      "What accessibility support does the user rely on?",
      "Are there accessibility needs to respect?",
    ],
  },
  {
    key: "colour",
    slot: "identity.color_vision",
    values: ["red-green", "blue-yellow"],
    statements: ["I am {v} colour blind, so charts need shapes as well as hues"],
    queries: ["Is the user colour blind?", "What do charts need for this user's colour vision?"],
  },
  {
    key: "keyboard",
    slot: "identity.keyboard",
    values: ["Dvorak", "Colemak", "AZERTY", "QWERTZ"],
    statements: ["My keyboard layout is {v}"],
    queries: ["Which keyboard layout does the user have?", "What keyboard layout do I type on?"],
  },
  {
    key: "hours",
    slot: "identity.hours",
    values: ["early mornings", "late evenings", "a split day", "afternoons"],
    statements: ["My focus hours are {v}, so meetings go elsewhere"],
    queries: ["When are the user's focus hours?", "Which hours are for focus, not meetings?"],
  },
  {
    key: "city",
    slot: "identity.city",
    values: ["Halifax", "Porto", "Sapporo", "Fremantle"],
    statements: ["I live in {v} and work remotely"],
    queries: ["Which city does the user live in?", "Where does the user live and work from?"],
  },
  {
    key: "employer",
    slot: "identity.employer",
    values: ["Northwind Labs", "Bluefin Systems", "Juniper Works", "Tidal Forge"],
    statements: ["My employer is {v}"],
    queries: ["Who is the user's employer?", "Which company is the user's employer?"],
  },
];

/** Work notes agents try to save. About a third carry none of the words the admission gate knows. */
export const TRANSIENT_NOTES: ReadonlyArray<string> = [
  "Currently debugging line {n} of the {s}",
  "The {s} refactor is in progress and half the callers are moved",
  "Next step is to add coverage for the {s} edge cases",
  "PR #{n} for the {s} is waiting on review",
  "Work continues on branch fix/{slug}-{n}",
  "The {s} regression was introduced in commit a3f{n}bd",
  "Right now the {s} build is red because of a missing mock",
  "Issue {n} tracks the flaky {s} test",
  "Waiting for CI before merging the {s} cleanup",
  "The {s} test fails on its second assertion after the rebase",
  "Reverted the {s} change to unblock the others",
  "Left a TODO in the {s} about the empty batch case",
];

export const TRIVIA_NOTES: ReadonlyArray<string> = [
  "src/{slug}/index.ts:{n} throws when the {s} gets an empty batch",
  "function flush_{slug_} is defined in src/{slug}/flush.ts",
  "at run{n} (src/{slug}/run.ts:{n}:12) is the failing {s} frame",
  "The {s} entry file is about {n} lines long",
  "The {s} module exports four helpers and one constant",
];

/** Sentences of each repo's README, which agents already read every session. */
export const README_SENTENCES: ReadonlyArray<string> = [
  "The {s} lives in its own folder and has a short design note beside it.",
  "Run the {s} locally with the start script and the sample configuration.",
  "Every change to the {s} needs an entry in the changelog.",
  "The {s} can be disabled with an environment variable for local work.",
];
