import { redirect } from "next/navigation";

// There is no Learn area any more: study tools live in chat (cards + overlays). Old links land in chat.
export default function LearnHomePage(): never {
  redirect("/app");
}
