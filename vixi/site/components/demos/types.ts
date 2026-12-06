/**
 * The data one demo window plays (messages/en/showcase.json → showcase.demos.<slug>). Everything visible is a string
 * from the message file; the player only decides when each piece appears.
 */
import type { IconName } from "@/components/marketing/icons";
import type { Pose } from "@/components/brand/mascot";

export type Tone = "plain" | "iris" | "success" | "warn";

/** The approval card in the chat: "Send · Send 2 replies?" with rows or quoted text, then a green done line. */
export type ApprovalCard = {
  kind: string;
  question: string;
  rows?: Array<[string, string]>;
  quotes?: Array<[string, string]>;
  done: string;
};

export type ChatScript = {
  prompt: string;
  steps: string[];
  /** Status line once done, e.g. "Done · 2 replies sent". */
  doneLabel: string;
  /** Memory chips shown under the steps ("Mom · loves Italian"). */
  chips?: string[];
  /** Choice pills (calendar times); `picked` is the chosen index. */
  options?: { label: string; items: string[]; picked: number };
  card?: ApprovalCard;
  answer: string;
};

export type RowItem = {
  title: string;
  sub?: string;
  right?: string;
  tag?: string;
  tagTone?: Tone;
  /** A one-letter avatar instead of an icon. */
  avatar?: string;
  icon?: IconName;
  /** A quiet mist bar (a notice) instead of a list row. */
  notice?: boolean;
  action?: string;
  /** The row (or its tag) appears only once you approve. */
  after?: boolean;
  /** Highlighted (the picked option). */
  picked?: boolean;
};

type PaneBase = { icon: IconName; title: string; sub?: string; meta?: string };

export type Pane =
  | (PaneBase & { kind: "rows"; items: RowItem[]; footer?: { label: string; value?: string; note?: string; after?: boolean } })
  | (PaneBase & { kind: "cards"; items: Array<{ label: string; value: string }>; note: string })
  | (PaneBase & { kind: "thread"; messages: Array<{ name: string; time: string; text: string; you?: boolean; after?: boolean }>; composer: string; sentBy: string })
  | (PaneBase & { kind: "calendar"; days: string[]; hours: string[]; events: Array<{ day: number; start: number; end: number; title: string; sub?: string; isNew?: boolean }> })
  | (PaneBase & { kind: "terminal"; badge?: string; follow?: string; lines: Array<{ k: "tool" | "out" | "ok" | "say" | "link"; text: string }>; pr?: { title: string; num: string; sub: string; chips: string[] } })
  | (PaneBase & { kind: "devices"; phone: { label: string; you: string; reply: string }; laptop: { label: string; file: string; lines: string[]; note: string } });

export type Scene = {
  topic: string;
  pose: Pose;
  /** A "Coming soon" badge in the title bar (the whole flow is not live yet). */
  soon?: boolean;
  chat: ChatScript;
  panes: Pane[];
};

export type DemoUi = {
  composer: string;
  steps: string;
  working: string;
  play: string;
  pause: string;
  comingSoon: string;
  label: string;
  edit: string;
  remove: string;
  approve: string;
  deny: string;
};
