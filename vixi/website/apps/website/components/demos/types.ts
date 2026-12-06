import type { Translator } from "@vixi/ui/lib/i18n/format";

export type DemoId =
  | "code"
  | "email"
  | "calendar"
  | "slack"
  | "travel"
  | "payments"
  | "memory"
  | "devices"
  | "github"
  | "shopping"
  | "ideas";

export type MascotPose =
  | "wave" | "hello2" | "code" | "calendar" | "mail" | "chat" | "travel" | "pay" | "devices" | "memory"
  | "sleep" | "celebrate" | "branch" | "shop" | "voice" | "idea" | "shield" | "read" | "build" | "music"
  | "morning" | "heart" | "peek" | "point" | "approve";

export type DemoMeta = {
  id: DemoId;
  pose: MascotPose;
  status: "live" | "soon";
};

/** A demo category's copy in the visitor's language (messages: demos.types.<id>). */
export type DemoCopy = {
  /** Short tab label. */
  label: string;
  /** One-line headline for the use case. */
  title: string;
  /** What the user says to Vixi in the demo. */
  prompt: string;
};

export const DEMOS: DemoMeta[] = [
  { id: "code", pose: "code", status: "live" },
  { id: "email", pose: "mail", status: "live" },
  { id: "calendar", pose: "calendar", status: "live" },
  { id: "slack", pose: "chat", status: "live" },
  { id: "travel", pose: "travel", status: "live" },
  { id: "payments", pose: "pay", status: "live" },
  { id: "memory", pose: "memory", status: "live" },
  { id: "devices", pose: "devices", status: "live" },
  { id: "github", pose: "branch", status: "live" },
  { id: "ideas", pose: "idea", status: "live" },
  { id: "shopping", pose: "shop", status: "live" },
];

export const DEMO_IDS: DemoId[] = DEMOS.map((d) => d.id);

export function demoMeta(id: DemoId): DemoMeta {
  return DEMOS.find((d) => d.id === id) ?? DEMOS[0];
}

/** Label, title and prompt of a demo category (`t`: a root translator). */
export function demoCopy(id: DemoId, t: Translator): DemoCopy {
  const k = `demos.types.${id}`;
  return { label: t(`${k}.label`), title: t(`${k}.title`), prompt: t(`${k}.prompt`) };
}
