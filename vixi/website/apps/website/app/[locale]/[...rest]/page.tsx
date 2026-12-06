import { notFound } from "next/navigation";

/** Unknown paths under a locale render that locale's 404 (app/[locale]/not-found.tsx). */
export default function CatchAll() {
  notFound();
}
