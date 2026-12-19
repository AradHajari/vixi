// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "Vixi AI",
    defaultDescription:
      "Vixi AI. One open-source workspace for all your coding agents, shared capabilities, and devices.",
    socialImageAlt:
      "Vixi AI: one open-source workspace for Claude Code, Codex, Antigravity, OpenCode, and Vixi Hermes with shared memory, computer use, and multi-device control.",
    homeLabel: "Vixi AI home",
    docs: "Docs",
    webApp: "Web app",
    download: "Download",
    starsLabel: "Star Vixi on GitHub, {stars} stars",
    githubStars: "{stars} on GitHub",
    language: "Language",
    mitLicensed: "MIT licensed",
    iosApp: "iOS app",
    androidApp: "Android app",
    terms: "Terms",
    privacy: "Privacy",
    security: "Security",
  },
  home: {
    title: "Vixi AI | One open-source workspace for all your AI agents",
    description:
      "Connect your own Claude Code, Codex, Antigravity, and OpenCode subscriptions alongside Vixi Hermes. Share memory, computer use, connectors, and devices across every agent.",
    heroTitle: ["Every AI agent you use.", "One shared workspace."],
    heroSub:
      "Run Claude Code, Codex, Antigravity, OpenCode, and Vixi Hermes from one fast app across desktop, web, and phone. Memory, computer use, browser control, and connectors work across all of them.",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    downloadForIos: "Download for iOS",
    downloadForAndroid: "Download for Android",
    sourceLink: "Open source on GitHub",
    alsoOnPhone: "Also on mobile:",
    screenshotAlt: "Vixi running Claude Code, Codex, Antigravity, and Vixi Hermes in one workspace",
    endorsementsTitle: "Shared capabilities for every agent",
    endorsementsSub:
      "Features live in Vixi, not trapped inside one model provider. Switch agents mid-project and everything comes with you.",
    endorsementsLabel: "Vixi shared capability layer",
    readPost: "Learn about {handle}",
    harnessTitle: "Bring your own subscriptions, plus Vixi Hermes",
    harnessBody:
      "Use the Claude Code, Codex, Antigravity, OpenCode, or ACP subscriptions you already pay for, and add Vixi Hermes whenever you want an always-on agent. Vixi gives every one of them the same shared tools and memory.",
    googleSignIn: "Google sign-in",
    harnessPoints: [
      "Your subscriptions stay yours. No token markup.",
      "Hand off a thread between Claude, Codex, and Vixi Hermes.",
      "Shared memory, computer use, and OAuth connectors across all agents.",
    ],
    gitVisualLabel:
      "Illustration of the Vixi Git workflow: review a diff, commit and push changes, and open a pull request.",
    prReady: "Ready",
    prCommits: "3 commits",
    viewDiff: "View diff",
    openPullRequest: "Open pull request",
    commitPush: "Commit & push",
    gitTitle: "One button to commit, push, and open a PR.",
    gitBody:
      "Every agent thread works in its own isolated Git worktree. Review the inline diff, approve the changes, and open a pull request on GitHub from the same window.",
    gitPoints: [
      "Isolated Git worktree per agent thread",
      "Inline diff review before you push",
      "Auto-generated PR titles and summaries",
      "Works with your existing GitHub auth",
    ],
    openTitle: "Open source at the core.",
    openPoints: [
      {
        lead: "Self-host or run locally.",
        rest: "Keep your code, memory, and device access under your control.",
      },
      {
        lead: "Add any agent or tool.",
        rest: "Built on MCP and ACP so new agents inherit Vixi capabilities automatically.",
      },
      {
        lead: "Multi-device out of the box.",
        rest: "Control laptops, desktops, and cloud boxes from desktop, web, or phone.",
      },
    ],
    stars: "{stars} on GitHub",
    forkOnGithub: "View on GitHub",
    browseSource: "Browse source",
    ctaTitle: "Give every agent you use the same superpowers.",
    ctaSub:
      "Vixi is free, open source, and fast. Install it, connect the coding agents you already pay for alongside Vixi Hermes, and control everything from one place.",
    otherPlatforms: "Other platforms",
  },
  download: {
    title: "Download Vixi for macOS, Windows, and Linux | Vixi AI",
    description:
      "Download Vixi for macOS, Windows, or Linux, or open the web and mobile apps. tavix.dev is the official Vixi AI download site.",
    breadcrumb: "Download",
    heading: "Download Vixi",
    channelLabel: "Release channel",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "On an Intel Mac? {link}.",
    intelLink: "Download the x64 build",
    linuxNote:
      "For in-app updates, install the .deb or run the AppImage directly. Extracted copies cannot update themselves.",
    mobile: "Mobile",
    iphoneIpad: "iPhone & iPad",
    terminal: "Terminal",
    tryOnce: "Or install from your terminal:",
    allBuilds: "All builds are on the {link}",
    releasesPage: "GitHub releases page",
    builtAgo: "Built {age}",
    releasesFallback: "Releases",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
