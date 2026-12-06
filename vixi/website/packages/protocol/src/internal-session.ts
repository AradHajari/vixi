// QA-022: an internal subagent / swarm-child chat (the gateway titles it "Subagent: <goal>") is working state of its
// parent chat, never a chat the user owns. Every list, search, notification and digest drops it; the parent chat's agent
// view (swarm run data) is the only way to open it.
export const INTERNAL_SESSION_TITLE = /^\s*subagent\s*:/i;
export const isInternalSessionTitle = (title: string | null | undefined): boolean => typeof title === "string" && INTERNAL_SESSION_TITLE.test(title);
