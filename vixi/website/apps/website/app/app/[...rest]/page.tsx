import { notFound } from "next/navigation";

/** Any /app/… URL that no page owns: renders app/app/not-found.tsx inside the app shell, with a 404 status. */
export default function UnknownAppRoute(): never {
  notFound();
}
