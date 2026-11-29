// Glyph for every shared ToolIcon key (packages/client/src/activity.ts).
import type { ToolIcon } from "@hermes/client";
import type { IconName } from "../ui";

export const TOOL_ICON: Record<ToolIcon, IconName> = {
  globe: "globe-outline", cursor: "navigate-outline", keyboard: "keypad-outline", scroll: "swap-vertical-outline", camera: "camera-outline",
  terminal: "terminal-outline", code: "code-slash-outline", file: "document-outline", "file-edit": "create-outline", search: "search-outline",
  brain: "bulb-outline", send: "paper-plane-outline", mail: "mail-outline", calendar: "calendar-outline", card: "card-outline",
  image: "image-outline", laptop: "laptop-outline", list: "list-outline", sparkle: "sparkles-outline", key: "key-outline", clock: "time-outline",
  home: "home-outline", music: "musical-notes-outline", github: "logo-github", tabs: "albums-outline", download: "download-outline",
  wrench: "construct-outline", chat: "chatbubble-outline", eye: "eye-outline", undo: "arrow-undo-outline", link: "link-outline",
};
export const toolIcon = (k: ToolIcon): IconName => TOOL_ICON[k] ?? "construct-outline";
