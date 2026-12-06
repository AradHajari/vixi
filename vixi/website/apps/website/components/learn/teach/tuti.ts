// Hand-off to the chat with a prefilled teacher prompt and `metadata.edu` (contract §4). The chat side (branch
// edu-web) reads `q` (composer text) and `edu` (EduChatMeta JSON) from /app; this is the one place to change.
import type { EduChatMeta } from "@hermes/protocol";

export function tutiChatHref(prompt: string, meta: EduChatMeta = {}): string {
  const q = new URLSearchParams({ q: prompt });
  if (Object.keys(meta).length) q.set("edu", JSON.stringify(meta));
  return `/app?${q}`;
}

export function practicePrompt(o: { className: string; topics: string[]; kind: "quiz" | "deck"; students?: string[] }): string {
  const what = o.kind === "deck" ? "a flashcard deck" : "a practice quiz";
  const who = o.students?.length ? ` and assign it to ${o.students.join(", ")}` : " and assign it to the whole class";
  return `Make ${what} for my class ${o.className} on ${o.topics.join(", ") || "the topics they missed"} from the class materials${who}.`;
}

export function draftAssignmentPrompt(a: { title: string; kind: string; className: string; subject?: string; gradeLevel?: string; topic?: string }): string {
  const what = a.kind === "essay" ? "an essay prompt with a Glow/Grow rubric" : a.kind === "quiz" ? "an online quiz with answer keys" : "a written worksheet with expected answers and a point-based rubric per question";
  return `Draft ${what} for my class ${a.className}${a.subject ? ` (${a.subject}${a.gradeLevel ? `, grade ${a.gradeLevel}` : ""})` : ""}: "${a.title}"${a.topic ? ` on ${a.topic}` : ""}. Put it in the assignment as a draft so I can review it before publishing.`;
}
