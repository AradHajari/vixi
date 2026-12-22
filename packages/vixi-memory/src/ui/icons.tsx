/** 16×16 stroke icons. Static paths only, never user text. */
const PATHS = {
  activity: "M2 8h2.8l1.7-4.5 3 9L11.2 8H14",
  archive: "M2.5 3.5h11v3h-11zM3.5 6.5v6h9v-6M6.5 9h3",
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  chevron: "M4.5 6.5 8 10l3.5-3.5",
  clock: "M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5M8 5v3.2l2.2 1.3",
  condense: "M8 2v4M6 4.2 8 6.2l2-2M8 14v-4M6 11.8l2-2 2 2M3 8h10",
  copy: "M5.5 5.5h7v8h-7zM10.5 5.5v-3h-7v8h2",
  decision: "M8 14V9.5M8 9.5 4 5.5V2.5M8 9.5l4-4V2.5M2.3 4 4 2.3 5.7 4M10.3 4 12 2.3 13.7 4",
  document: "M4 2h5l3 3v9H4zM9 2v3h3M6 8.5h4M6 11h4",
  dot: "M8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3",
  down: "M8 3v10M4 9l4 4 4-4",
  edit: "M3 13l.6-2.8L10.7 3.1l2.2 2.2-7.1 7.1zM9.3 4.5l2.2 2.2",
  entity: "M8 2.5 13.5 8 8 13.5 2.5 8z",
  heart: "M8 13S2.5 9.8 2.5 6.2A2.9 2.9 0 0 1 8 4.9a2.9 2.9 0 0 1 5.5 1.3C13.5 9.8 8 13 8 13",
  link: "M6.7 9.3l2.6-2.6M7.3 4.7l1-1a2.83 2.83 0 0 1 4 4l-1 1M8.7 11.3l-1 1a2.83 2.83 0 0 1-4-4l1-1",
  merge: "M4 2.5v3.2L8 9.5v4M12 2.5v3.2L8 9.5M6 11.5l2 2 2-2",
  moon: "M13 9.6A5.5 5.5 0 1 1 6.4 3 4.4 4.4 0 0 0 13 9.6",
  move: "M8 2v12M2 8h12M6.3 3.7 8 2l1.7 1.7M6.3 12.3 8 14l1.7-1.7M3.7 6.3 2 8l1.7 1.7M12.3 6.3 14 8l-1.7 1.7",
  pin: "M9.8 2.2l4 4-1 .5-2.3 2.3-.3 2.7-1 .6-5.5-5.5.6-1 2.7-.3L9.3 3.2zM6 10l-3.5 3.5",
  plus: "M8 3v10M3 8h10",
  question:
    "M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5M6.4 6.4A1.65 1.65 0 1 1 8.5 8C8.1 8.2 8 8.4 8 8.9M8 11v.1",
  search: "M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9M10.3 10.3l3.2 3.2",
  shield: "M8 2l5 1.8v3.7c0 3.1-2.1 5.3-5 6.5-2.9-1.2-5-3.4-5-6.5V3.8z",
  spark: "M8 2l1.5 4.5L14 8 9.5 9.5 8 14 6.5 9.5 2 8l4.5-1.5z",
  steps: "M6 4h7.5M6 8h7.5M6 12h7.5M2.8 4v.1M2.8 8v.1M2.8 12v.1",
  sun: "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6M8 1.8v1.2M8 13v1.2M1.8 8H3M13 8h1.2M3.6 3.6l.9.9M11.5 11.5l.9.9M12.4 3.6l-.9.9M4.5 11.5l-.9.9",
  sync: "M13 6.5A5.3 5.3 0 0 0 3.6 5M3 9.5A5.3 5.3 0 0 0 12.4 11M3.5 2.3V5h2.7M12.5 13.7V11H9.8",
  target: "M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5M8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  undo: "M3 6.5h6.5a3.5 3.5 0 0 1 0 7H6M5.7 3.5l-3 3 3 3",
  unlink: "M7.3 4.7l1-1a2.83 2.83 0 0 1 4 4l-1 1M8.7 11.3l-1 1a2.83 2.83 0 0 1-4-4l1-1M3 3l10 10",
  up: "M8 13V3M4 7l4-4 4 4",
  user: "M8 2.5a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5M2.8 13.5c.5-2.4 2.6-3.5 5.2-3.5s4.7 1.1 5.2 3.5",
  warning: "M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.1",
  x: "M4 4l8 8M12 4l-8 8",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { readonly name: IconName }) {
  return (
    <svg
      aria-hidden
      className="vm-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export type Tone = "accent" | "teal" | "success" | "warning" | "danger" | "neutral";

/** The tinted square that leads a row. */
export function Tile({
  icon,
  tone = "accent",
}: {
  readonly icon: IconName;
  readonly tone?: Tone | undefined;
}) {
  return (
    <span aria-hidden className="vm-tile" data-tone={tone}>
      <Icon name={icon} />
    </span>
  );
}

/** Growth rings with the newest memory on the outermost one. */
export function RingsMark({ size }: { readonly size: number }) {
  return (
    <svg aria-hidden className="vm-rings" viewBox="0 0 48 48" width={size} height={size}>
      <path d="M24.5 3.5c11.6.2 20.3 8.9 20 20.7-.3 11.9-9.2 20.5-20.7 20.3C12 44.3 3.3 35.7 3.5 24 3.7 12.2 12.8 3.3 24.5 3.5z" />
      <path d="M24.2 11c7.6 0 12.9 5.6 12.8 13.2-.1 7.5-5.9 12.9-13.2 12.8C16.3 36.9 11 31.4 11 23.9 11 16.5 16.7 11 24.2 11z" />
      <path d="M23.8 17.8c3.7-.1 6.4 2.6 6.4 6.2s-2.6 6.2-6.2 6.2-6.2-2.5-6.2-6.1 2.5-6.2 6-6.3z" />
      <circle cx="23.800" cy="24" r="2.600" />
      <circle className="vm-rings-seed" cx="38.400" cy="9.800" r="5" />
    </svg>
  );
}
