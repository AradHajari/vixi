import { redirect } from "next/navigation";

// "What Vixi knows" lives at /app/memory. /app/knows is the name people (and old links) guess: send it there.
export default function KnowsRedirectPage(): never {
  redirect("/app/memory");
}
