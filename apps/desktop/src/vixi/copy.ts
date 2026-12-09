// Copy for the Vixi-only surfaces (Vixi Account page, Vixi Cloud card). English for now: the product
// ships English first. Kept in one module so a locale layer can replace it without touching components.

export const VIXI_ACCOUNT_COPY = {
  title: 'Vixi Account',
  navLabel: 'Vixi Account',
  intro: 'Your Vixi account, plan and the Vixi models this agent uses.',
  accountSection: 'Account',
  modelsSection: 'Models',
  signOutSection: 'Sign out',
  signedOutTitle: 'Sign in to Vixi',
  signedOutBody: "Sign in with your Vixi account to use Vixi's models and connect your Vixi Cloud agent.",
  signIn: 'Sign in to Vixi',
  createAccount: 'Create an account',
  unnamed: 'Vixi account',
  manageAccount: 'Manage account',
  managePlan: 'Manage plan',
  planTitle: (plan?: null | string) => (plan ? `${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan` : 'Plan'),
  planBody: 'Change plan, payment method and invoices on your Vixi account.',
  allowanceTitle: 'Model allowance',
  allowanceOf: (used: string, limit: string) => `${used} of ${limit} used`,
  period: (period: string) => ` this ${period}`,
  modelsTitle: 'Available models',
  modelsFallback: 'Your plan’s models appear here once Vixi lists them.',
  keyTitle: 'Model key',
  keyBody: 'Kept on this computer. Signing out removes it here; your other devices stay signed in.',
  signOutTitle: 'Sign out of Vixi on this agent',
  signOutBody: 'Vixi models stop working here until you sign in again.',
  signOut: 'Sign out',
  signOutConfirmTitle: 'Sign out of Vixi?',
  signOutConfirmBody:
    'This agent stops using Vixi models until you sign in again. Your account and plan are not affected.',
  signOutFailed: 'Could not sign out of Vixi',
  cancel: 'Cancel',
  retry: 'Try again',
  loadFailedTitle: 'Your Vixi account could not be loaded',
  loadFailedBody: 'Check that this agent is running, then try again.',
  unavailableTitle: 'Vixi Account is not available here',
  unavailableBody: 'This agent runs a version without the Vixi account service. Manage your account on the web.'
} as const

export const VIXI_CLOUD_COPY = {
  title: 'Vixi Cloud',
  description: 'Your always-on Vixi agent in the cloud. Connect it here to use it beside this computer.',
  connect: 'Connect my Vixi agent',
  connecting: 'Connecting…',
  open: 'Open',
  wake: 'Wake agent',
  waking: 'Waking your agent…',
  start: 'Start a cloud agent',
  signIn: 'Sign in to Vixi',
  signedOut: 'Sign in to your Vixi account to connect your cloud agent.',
  running: 'Your agent is running.',
  sleeping: 'Your agent is asleep. Wake it to connect; it starts in a few seconds.',
  provisioning: 'Your agent is being set up. This takes a minute.',
  none: 'You have no cloud agent yet. Start one from your Vixi account.',
  connected: 'Connected. Sign in to your agent in the window that opened.',
  alreadyConnected: 'Your Vixi agent is already in your connections.',
  failed: 'Could not connect your Vixi agent',
  retry: 'Try again'
} as const

export const VIXI_RELAY_COPY = {
  title: 'Sharing with your Vixi agent',
  cardTitle: 'Your computer',
  cardBody:
    'Let your cloud agent use your signed-in Chrome, for this session only. Risky steps still ask you first, and you can stop at any time.',
  chromeLabel: 'Your Chrome',
  chromeHint: 'Pages, tabs and sites you are signed in to.',
  computerLabel: 'This computer',
  computerHint: 'Screen, mouse and keyboard, through computer use.',
  // Commands, files and the screen go through "Execution on this computer" (upstream's paired computer).
  executionHint: (mode: string) =>
    `Commands, files and the screen: "Execution on this computer" under Your computer, now ${mode}.`,
  consent: 'Nothing is shared until you start.',
  start: 'Start sharing',
  starting: 'Starting…',
  stop: 'Stop',
  chrome: 'your Chrome',
  computer: 'this computer',
  both: 'your Chrome and this computer',
  dryRunTag: '(dry run)',
  using: (what: string) => `Your Vixi agent can use ${what}`,
  connecting: (what: string) => `Connecting ${what} to your Vixi agent…`,
  reconnecting: (what: string) => `Reconnecting ${what} to your Vixi agent…`,
  waiting: (what: string) => `Waiting for your Vixi agent to start, then sharing ${what}`,
  started: (what: string) => `Your Vixi agent can now use ${what}. Stop it from the bar at the bottom.`,
  ended: 'Sharing stopped',
  endedBody: 'Your Vixi agent can no longer use this computer.',
  startFailed: 'Could not start sharing',
  stopFailed: 'Could not stop sharing'
}

export const VIXI_PAIRED_COPY = {
  title: 'Computers your agent can use',
  empty:
    'None yet. Turn on "Execution on this computer" under Your computer, then chat with your Vixi Cloud agent from this app.',
  online: 'Online',
  offline: 'Offline',
  neverSeen: 'Not seen yet',
  seen: (when: string) => `Last seen ${when}`,
  screen: 'Screen control',
  execution: { always: 'Always allowed', ask: 'Asks every time', off: 'Turned off' }
} as const

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('#', String(n)))

export const VIXI_SHARE_COPY = {
  menuItem: 'Share…',
  chatTitle: 'Share chat',
  fileTitle: 'Share file',
  chatBody:
    'Anyone with the link can read a copy of this chat as it is now. Tool output is left out and secrets are removed.',
  fileBody: (name: string) => `Anyone with the link can view and download ${name}.`,
  activeLinks: 'Active links',
  expiresLabel: 'Link expires',
  expiry: { never: 'Never', 1: '1 day', 7: '7 days', 30: '30 days' },
  create: 'Create link',
  creating: 'Creating link…',
  createAnother: 'New link',
  copyLink: 'Copy link',
  copied: 'Link copied',
  createdNotCopied: 'Link created',
  stop: 'Stop sharing',
  stopConfirm: 'Stop sharing this link?',
  stopping: 'Stopping…',
  stopped: 'Link stopped',
  cancel: 'Cancel',
  done: 'Done',
  allLinks: 'All shared links',
  loading: 'Loading links…',
  meta: (expiresAt: null | string, opens: number, fmt: (iso: string) => string) =>
    [expiresAt ? `Expires ${fmt(expiresAt)}` : 'No expiry', plural(opens, 'Opened once', 'Opened # times')].join(' · '),
  errors: {
    signed_out: 'Sign in to your Vixi account to share. Settings → Vixi Account.',
    shares_unavailable: 'Sharing is not set up on this Vixi service yet.',
    unavailable: 'This agent runs a version without sharing.',
    too_many_shares: 'You have too many active links. Stop sharing some first.',
    unreachable: 'Vixi could not be reached. Check your connection and try again.',
    read_failed: 'The file could not be read.',
    generic: 'Could not share. Try again.'
  } as Record<string, string>
} as const
